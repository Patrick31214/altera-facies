import { and, eq, isNull, sql } from 'drizzle-orm';
import { grants, memberships, type paymentAccounts, type paymentCharges, type paymentPayouts, type Tx } from '@af/db';
import type { Services } from '../actions/types';
import { L } from '../i18n/index';
import { formatMoney } from '../money/index';
import { notifyNetwork } from '../network/notify';

/**
 * Payment notifications (category "payments"), delivered by the platform's notifications with a
 * deep link to the exact charge, account or payout (law 13): a patient's payment received, failed
 * or refunded, a dispute opened or decided, the receiving account's status changing, and a payout
 * that failed. Subscription charges notify through billing (charging.ts) and are skipped here.
 */
type ChargeRow = typeof paymentCharges.$inferSelect;
type AccountRow = typeof paymentAccounts.$inferSelect;
type PayoutRow = typeof paymentPayouts.$inferSelect;

const money = (cents: number, currency: string) => ({ pt: formatMoney(cents, currency, 'pt-BR'), en: formatMoney(cents, currency, 'en'), es: formatMoney(cents, currency, 'es') });

/** Active members of an organization holding a permission there (any unit of it, or organization-wide). */
export async function orgUsersWith(tx: Tx, organizationId: string, permission: string): Promise<string[]> {
  const r = await tx
    .selectDistinct({ userId: grants.userId })
    .from(grants)
    .innerJoin(memberships, and(eq(memberships.userId, grants.userId), eq(memberships.organizationId, organizationId), isNull(memberships.deletedAt), eq(memberships.status, 'active')))
    .where(and(eq(grants.permissionKey, permission), isNull(grants.deletedAt), eq(grants.organizationId, organizationId), sql`(${grants.expiresAt} is null or ${grants.expiresAt} > now())`));
  return r.map((x) => x.userId);
}

/** Platform users holding a permission at platform scope (who hears about the platform's own payouts). */
export async function platformUsersWith(tx: Tx, permission: string): Promise<string[]> {
  const r = await tx
    .selectDistinct({ userId: grants.userId })
    .from(grants)
    .where(and(eq(grants.permissionKey, permission), eq(grants.scopeType, 'platform'), isNull(grants.deletedAt), sql`(${grants.expiresAt} is null or ${grants.expiresAt} > now())`));
  return r.map((x) => x.userId);
}

const chargeLink = (c: ChargeRow) => `/financeiro/recebimentos/cobrancas/${c.id}`;

/** What a charge's new status means for the clinic, or null when nobody needs to hear about it. */
export function chargeNotice(c: ChargeRow, previous: ChargeRow['status']): { kind: string; permission: string; title: ReturnType<typeof L>; body: ReturnType<typeof L> } | null {
  if (c.purpose !== 'patient' || !c.organizationId) return null;
  const m = money(c.amountCents, c.currency);
  const r = money(c.refundedCents, c.currency);
  switch (c.status) {
    case 'paid':
      if (previous === 'disputed') {
        return {
          kind: 'payment.dispute_won',
          permission: 'payments.dispute.read',
          title: L('Contestação vencida', 'Dispute won', 'Disputa ganada'),
          body: L(`A contestação de ${m.pt} foi decidida a favor da clínica: ${c.description}`, `The ${m.en} dispute was decided in the clinic’s favour: ${c.description}`, `La disputa de ${m.es} se resolvió a favor de la clínica: ${c.description}`),
        };
      }
      return {
        kind: 'payment.paid',
        permission: 'payments.charge.read',
        title: L('Pagamento recebido', 'Payment received', 'Pago recibido'),
        body: L(`${m.pt} pagos: ${c.description}`, `${m.en} paid: ${c.description}`, `${m.es} pagados: ${c.description}`),
      };
    case 'failed':
      return {
        kind: 'payment.failed',
        permission: 'payments.charge.read',
        title: L('Pagamento não aprovado', 'Payment failed', 'Pago no aprobado'),
        body: L(`O pagamento de ${m.pt} não foi aprovado: ${c.description}. Envie um novo link ao paciente.`, `The ${m.en} payment failed: ${c.description}. Send the patient a new link.`, `El pago de ${m.es} no fue aprobado: ${c.description}. Envíe un nuevo enlace al paciente.`),
      };
    case 'refunded':
    case 'partially_refunded':
      if (previous === 'disputed') {
        return {
          kind: 'payment.dispute_lost',
          permission: 'payments.dispute.read',
          title: L('Contestação perdida', 'Dispute lost', 'Disputa perdida'),
          body: L(`A contestação de ${m.pt} foi decidida a favor do pagador: ${c.description}`, `The ${m.en} dispute was decided for the payer: ${c.description}`, `La disputa de ${m.es} se resolvió a favor del pagador: ${c.description}`),
        };
      }
      return {
        kind: c.status === 'refunded' ? 'payment.refunded' : 'payment.partially_refunded',
        permission: 'payments.charge.read',
        title: L('Estorno concluído', 'Refund completed', 'Reembolso completado'),
        body: L(`${r.pt} estornados de ${m.pt}: ${c.description}`, `${r.en} refunded of ${m.en}: ${c.description}`, `${r.es} reembolsados de ${m.es}: ${c.description}`),
      };
    case 'disputed':
      return {
        kind: 'payment.disputed',
        permission: 'payments.dispute.manage',
        title: L('Contestação aberta', 'Dispute opened', 'Disputa abierta'),
        body: L(`O pagador contestou ${m.pt}: ${c.description}. Responda dentro do prazo.`, `The payer disputed ${m.en}: ${c.description}. Respond before the deadline.`, `El pagador disputó ${m.es}: ${c.description}. Responda dentro del plazo.`),
      };
    default:
      return null;
  }
}

export async function notifyChargeChange(tx: Tx, services: Services, charge: ChargeRow, previous: ChargeRow['status']): Promise<void> {
  const notice = chargeNotice(charge, previous);
  if (!notice) return;
  const userIds = await orgUsersWith(tx, charge.organizationId, notice.permission);
  await notifyNetwork(tx, services, {
    userIds,
    category: 'payments',
    kind: notice.kind,
    title: notice.title,
    body: notice.body,
    link: chargeLink(charge),
    organizationId: charge.organizationId,
    dedupeKey: `${notice.kind}:${charge.id}:${charge.status}:${charge.refundedCents}`,
  });
}

/** The receiving account changed status (approved, restricted, disabled): its managers hear about it. */
export async function notifyAccountChange(tx: Tx, services: Services, before: AccountRow, after: Pick<AccountRow, 'status' | 'chargesEnabled'>): Promise<void> {
  if (!before.organizationId || (before.status === after.status && before.chargesEnabled === after.chargesEnabled)) return;
  const ok = after.status === 'active' && after.chargesEnabled;
  const userIds = await orgUsersWith(tx, before.organizationId, 'payments.account.manage');
  await notifyNetwork(tx, services, {
    userIds,
    category: 'payments',
    kind: ok ? 'payment_account.active' : 'payment_account.attention',
    title: ok ? L('Conta de recebimento ativa', 'Receiving account active', 'Cuenta de cobro activa') : L('Conta de recebimento precisa de atenção', 'Receiving account needs attention', 'La cuenta de cobro necesita atención'),
    body: ok
      ? L('A clínica já pode receber pagamentos de pacientes.', 'The clinic can now receive patient payments.', 'La clínica ya puede recibir pagos de pacientes.')
      : L('O provedor de pagamentos pediu dados ou pausou os recebimentos. Veja o que falta.', 'The payment provider asked for details or paused payments. See what is missing.', 'El proveedor de pagos pidió datos o pausó los cobros. Vea lo que falta.'),
    link: '/financeiro/recebimentos',
    organizationId: before.organizationId,
    dedupeKey: `payment_account:${before.id}:${after.status}:${after.chargesEnabled}:${services.now().toISOString().slice(0, 10)}`,
  });
}

/** A payout failed: the clinic for money it receives; the Founder and platform finance for payouts the platform sends. */
export async function notifyPayoutFailed(tx: Tx, services: Services, payout: PayoutRow, reason: string | null): Promise<void> {
  const m = money(payout.amountCents, payout.currency);
  const why = reason ?? '—';
  const title = L('Repasse não concluído', 'Payout failed', 'Liquidación no completada');
  const dedupeKey = `payout.failed:${payout.id}`;
  if (payout.direction === 'incoming' && payout.organizationId) {
    const userIds = await orgUsersWith(tx, payout.organizationId, 'payments.payout.read');
    await notifyNetwork(tx, services, {
      userIds,
      category: 'payments',
      kind: 'payout.failed',
      title,
      body: L(`O provedor não conseguiu transferir ${m.pt} para a conta da clínica (${why}).`, `The provider could not transfer ${m.en} to the clinic’s account (${why}).`, `El proveedor no pudo transferir ${m.es} a la cuenta de la clínica (${why}).`),
      link: '/financeiro/recebimentos',
      organizationId: payout.organizationId,
      dedupeKey,
    });
    return;
  }
  const founder = await services.permissions.founderId();
  const userIds = [...new Set([...(founder ? [founder] : []), ...(await platformUsersWith(tx, 'platform.payment.read'))])];
  await notifyNetwork(tx, services, {
    userIds,
    category: 'payments',
    kind: 'payout.failed',
    title,
    body: L(`O repasse de ${m.pt} falhou (${why}). Revise e reenvie.`, `The ${m.en} payout failed (${why}). Review and resend.`, `La liquidación de ${m.es} falló (${why}). Revise y reenvíe.`),
    link: `/founder/afiliados/repasses/${payout.id}`,
    dedupeKey,
  });
}
