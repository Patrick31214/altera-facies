import { newId, paymentCharges, paymentDisputes, paymentPayouts, withContext } from '@af/db';

type Db = Parameters<typeof withContext>[0];

/**
 * Development data ONLY (called by seed.ts): Clínica Aurora's receiving side of /financeiro/recebimentos
 * — two card charges a patient disputed (one waiting for the clinic's response, one already won)
 * and the provider's payouts to the clinic's bank account (one paid, one that failed). In
 * production these rows only come from the payment providers' notifications.
 */
export async function seedPayments(db: Db, orgId: string, clinicId: string): Promise<void> {
  const day = 86_400_000;
  const now = Date.now();
  const ref = (prefix: string) => `${prefix}_dev_${newId().replace(/-/g, '').slice(-16)}`;
  const charge = (description: string, amountCents: number, status: 'disputed' | 'paid', paidDaysAgo: number) => ({
    id: newId(),
    organizationId: orgId,
    clinicId,
    purpose: 'patient' as const,
    provider: 'stripe' as const,
    providerChargeRef: ref('pi'),
    amountCents,
    currency: 'BRL',
    methods: ['card' as const],
    method: 'card' as const,
    status,
    description,
    payerName: 'Paciente de demonstração',
    payerPartyType: 'payer' as const,
    linkToken: newId().replace(/-/g, ''),
    expiresAt: new Date(now - (paidDaysAgo - 7) * day),
    paidAt: new Date(now - paidDaysAgo * day),
    idempotencyKey: `seed:charge:${newId()}`,
  });
  await withContext(db, { scope: 'system' }, async (tx) => {
    const open = charge('Preenchimento labial · 1 ml', 180_000, 'disputed', 20);
    const won = charge('Toxina botulínica · terço superior', 120_000, 'paid', 60);
    await tx.insert(paymentCharges).values([open, won]);
    await tx.insert(paymentDisputes).values([
      {
        id: newId(),
        organizationId: orgId,
        chargeId: open.id,
        provider: 'stripe',
        providerDisputeRef: ref('dp'),
        amountCents: 180_000,
        currency: 'BRL',
        reason: 'product_not_received',
        status: 'needs_response',
        evidenceDueBy: new Date(now + 6 * day),
        openedAt: new Date(now - 2 * day),
      },
      {
        id: newId(),
        organizationId: orgId,
        chargeId: won.id,
        provider: 'stripe',
        providerDisputeRef: ref('dp'),
        amountCents: 120_000,
        currency: 'BRL',
        reason: 'fraudulent',
        status: 'won',
        evidenceNote: 'Procedimento realizado em consultório, termo de consentimento assinado pela paciente e fotos do antes e depois anexadas.',
        respondedAt: new Date(now - 50 * day),
        openedAt: new Date(now - 55 * day),
        closedAt: new Date(now - 40 * day),
      },
    ]);
    await tx.insert(paymentPayouts).values([
      { id: newId(), direction: 'incoming', beneficiaryType: 'organization', organizationId: orgId, provider: 'stripe', providerPayoutRef: ref('po'), amountCents: 412_350, currency: 'BRL', method: 'provider', status: 'paid', paidAt: new Date(now - 3 * day), description: 'Repasse do provedor', idempotencyKey: `seed:payout:${newId()}` },
      { id: newId(), direction: 'incoming', beneficiaryType: 'organization', organizationId: orgId, provider: 'stripe', providerPayoutRef: ref('po'), amountCents: 98_700, currency: 'BRL', method: 'provider', status: 'failed', failureReason: 'conta bancária encerrada', description: 'Repasse do provedor', idempotencyKey: `seed:payout:${newId()}` },
    ]);
  });
}
