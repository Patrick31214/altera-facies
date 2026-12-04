import { and, eq, isNull } from 'drizzle-orm';
import { type paymentPayouts, salesAgents, type Tx } from '@af/db';
import type { Services } from '../actions/types';
import { aadFor } from '../crypto/fields';
import { L } from '../i18n/index';
import { formatMoney } from '../money/index';
import { notifyNetwork } from '../network/notify';
import { payoutRouteOf, type PayoutRoute } from '../partners/route';

/**
 * Build 4 — sales-agent payouts: where an agent is paid and what happens when the provider
 * answers. Commissions of an agent payout stay reserved while the payout is alive and count as
 * available again as soon as it is rejected, fails or is canceled (sales_payout_items only count
 * payouts that are not failed or canceled), so a returned payout needs no ledger entry; the agent
 * is told where the money is.
 */
type AgentRow = typeof salesAgents.$inferSelect;
type PayoutRow = typeof paymentPayouts.$inferSelect;

export const agentPixAad = (agentId: string) => aadFor('sales_agents', 'pix_key', agentId);
export const agentTaxAad = (agentId: string) => aadFor('sales_agents', 'tax_id', agentId);

/** Where the agent's payout details say the money goes (the country of the details, else the first country covered, else Brazil). */
export const agentPayoutCountry = (a: AgentRow) => a.payoutCountryCode ?? a.countries[0] ?? 'BR';

/** How an agent is paid: Pix (Asaas) where the country pays out by Pix, else their Stripe connected account. */
export function agentPayoutRoute(tx: Tx, services: Services, agent: AgentRow): Promise<PayoutRoute> {
  return payoutRouteOf(tx, services, {
    countryCode: agentPayoutCountry(agent),
    pixKeyType: agent.pixKeyType,
    pixKeyCiphertext: agent.pixKeyCiphertext,
    pixKeyHint: agent.pixKeyHint,
    payoutAccountId: agent.payoutAccountId,
    pixAad: agentPixAad(agent.id),
  });
}

/** What the agent's details allow, without decrypting anything. */
export const agentPayoutMethod = (a: Pick<AgentRow, 'pixKeyCiphertext' | 'payoutAccountId'>): 'pix' | 'stripe' | 'none' => (a.pixKeyCiphertext ? 'pix' : a.payoutAccountId ? 'stripe' : 'none');

/** The agent's own page for earnings and payouts (law 13: notifications open the exact payout). */
export const agentPayoutLink = (payoutId: string) => `/founder/agentes/meus-ganhos?repasse=${payoutId}`;

async function agentOfPayout(tx: Tx, payout: PayoutRow): Promise<AgentRow | null> {
  // Network payouts always carry the beneficiary (payment_payouts_beneficiary constraint).
  if (payout.beneficiaryType !== 'sales_agent') return null;
  const [a] = await tx.select().from(salesAgents).where(and(eq(salesAgents.userId, payout.beneficiaryUserId!), isNull(salesAgents.deletedAt)));
  return a ?? null;
}

const money = (cents: number, currency: string) => ({ pt: formatMoney(cents, currency, 'pt-BR'), en: formatMoney(cents, currency, 'en'), es: formatMoney(cents, currency, 'es') });

/** A paid agent payout: the agent is told where the money went (once per payout). */
export async function agentPayoutPaid(tx: Tx, services: Services, payout: PayoutRow): Promise<boolean> {
  const agent = await agentOfPayout(tx, payout);
  if (!agent) return false;
  const m = money(payout.amountCents, payout.currency);
  await notifyNetwork(tx, services, {
    userIds: [agent.userId],
    category: 'sales',
    kind: 'agent_payout.paid',
    title: L('Repasse enviado', 'Payout sent', 'Pago enviado'),
    body: L(`${m.pt} foram enviados para ${payout.destinationHint ?? 'sua conta'}.`, `${m.en} were sent to ${payout.destinationHint ?? 'your account'}.`, `${m.es} fueron enviados a ${payout.destinationHint ?? 'su cuenta'}.`),
    link: agentPayoutLink(payout.id),
    dedupeKey: `agent-payout-paid:${payout.id}`,
  });
  return true;
}

/**
 * A rejected, failed or canceled agent payout (callers pass only those): its commissions are
 * available again (the payout no longer reserves them); the agent is told once.
 */
export async function agentPayoutReturned(tx: Tx, services: Services, payout: PayoutRow, reason: string): Promise<boolean> {
  const agent = await agentOfPayout(tx, payout);
  if (!agent) return false;
  const m = money(payout.amountCents, payout.currency);
  const why = reason.slice(0, 200);
  await notifyNetwork(tx, services, {
    userIds: [agent.userId],
    category: 'sales',
    kind: 'agent_payout.returned',
    title: L('Repasse não realizado', 'Payout not made', 'Pago no realizado'),
    body: L(`${m.pt} voltaram para o seu saldo disponível (${why}).`, `${m.en} went back to your available balance (${why}).`, `${m.es} volvieron a su saldo disponible (${why}).`),
    link: agentPayoutLink(payout.id),
    dedupeKey: `agent-payout-returned:${payout.id}`,
  });
  return true;
}
