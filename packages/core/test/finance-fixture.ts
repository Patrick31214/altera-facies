import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { withContext } from '@af/db';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, makeFounder, stepUp, type Harness, type Session } from './harness';

/**
 * Finance tests: an organization with two units (Centro, Sul), its team, a priced procedure with a
 * completed session (product by lot, 45 minutes), hourly costs and patient charges in every state.
 * Charges and refunds are written the way the payments layer stores them (system context): the
 * finance module only reads them.
 */
export interface FinanceFixture {
  readonly c: ClinicFixture;
  readonly other: ClinicFixture;
  readonly pro: Session;
  readonly rec: Session;
  readonly fin: Session;
  readonly mgr: Session;
  readonly sul: string;
  /** Today in the units' time zone (America/Sao_Paulo). */
  readonly today: string;
  readonly toxin: { id: string };
  readonly filler: { id: string };
  readonly patientId: string;
  readonly sessionId: string;
  readonly lotId: string;
  readonly charges: Record<'session' | 'sul' | 'usd' | 'overdue10' | 'overdue40' | 'upcoming', string>;
}

export const SP = 'America/Sao_Paulo';
export const localToday = (now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: SP }).format(now);
export const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export interface ChargeSeed {
  clinicId: string | null;
  amountCents: number;
  currency?: string;
  status: string;
  paidAt?: Date | null;
  expiresAt: Date;
  method?: string | null;
  installments?: number | null;
  providerFeeCents?: number | null;
  applicationFeeCents?: number;
  refundedCents?: number;
  patientId?: string | null;
  payerName?: string;
  sourceType?: string | null;
  sourceId?: string | null;
  description?: string;
}

export async function seedCharge(h: Harness, orgId: string, s: ChargeSeed): Promise<string> {
  const r = await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.execute<{ id: string }>(sql`
      insert into payment_charges (organization_id, clinic_id, purpose, provider, amount_cents, currency, refunded_cents, application_fee_cents, provider_fee_cents,
        methods, method, installments, status, description, payer_name, payer_party_type, payer_party_id, source_type, source_id, link_token, expires_at, paid_at, idempotency_key)
      values (${orgId}, ${s.clinicId}, 'patient', 'asaas', ${s.amountCents}, ${s.currency ?? 'BRL'}, ${s.refundedCents ?? 0}, ${s.applicationFeeCents ?? 0}, ${s.providerFeeCents ?? null},
        array['card', 'pix']::text[], ${s.method ?? null}, ${s.installments ?? null}, ${s.status}, ${s.description ?? 'Atendimento'}, ${s.payerName ?? 'Carla Mendes'},
        ${s.patientId ? 'patient' : null}, ${s.patientId ?? null}, ${s.sourceType ?? null}, ${s.sourceId ?? null}, ${randomBytes(16).toString('hex')},
        ${s.expiresAt.toISOString()}::timestamptz, ${s.paidAt ? s.paidAt.toISOString() : null}::timestamptz, ${randomBytes(8).toString('hex')})
      returning id`),
  );
  return r.rows[0]!.id;
}

export async function seedRefund(
  h: Harness,
  orgId: string,
  chargeId: string,
  amountCents: number,
  at: Date,
  currency = 'BRL',
): Promise<void> {
  await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.execute(sql`
      insert into payment_refunds (organization_id, charge_id, amount_cents, currency, reason, status, idempotency_key, created_at)
      values (${orgId}, ${chargeId}, ${amountCents}, ${currency}, 'pedido da paciente', 'succeeded', ${randomBytes(8).toString('hex')}, ${at.toISOString()}::timestamptz)`),
  );
}

export async function sqlRows<T extends Record<string, unknown>>(
  h: Harness,
  q: ReturnType<typeof sql>,
): Promise<T[]> {
  return (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<T>(q))).rows as T[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export async function financeFixture(h: Harness, prefix: string): Promise<FinanceFixture> {
  const founder = await makeFounder(h, `founder@${prefix}.test`);
  const c = await clinicFixture(h, { founder, clinics: ['Centro', 'Sul'] });
  const other = await clinicFixture(h, { founder });
  const sul = c.clinicIds[1]!;
  const pro = await c.member('professional', `pro@${prefix}.test`, 'Dra. Paula');
  const rec = await c.member('reception', `rec@${prefix}.test`, 'Rita');
  const fin = await c.member('finance', `fin@${prefix}.test`, 'Fábio');
  const mgr = await c.member('unit_manager', `mgr@${prefix}.test`, 'Gustavo');
  await stepUp(h, fin);
  await stepUp(h, c.owner);
  const now = h.services.now();
  const today = localToday(now);
  const opts = { session: c.owner, tenant: c.tenant };

  const toxin = await call<{ id: string }>(
    h,
    'procedures.create',
    {
      name: 'Toxina botulínica',
      category: 'toxin',
      durationMinutes: 45,
      price: { amountCents: 50000, currency: 'BRL' },
    },
    opts,
  );
  const filler = await call<{ id: string }>(
    h,
    'procedures.create',
    { name: 'Preenchimento labial', category: 'filler', durationMinutes: 60 },
    opts,
  );
  const product = await call<{ id: string }>(
    h,
    'stock.products.create',
    {
      kind: 'toxin',
      name: 'Toxina A 100U',
      stockUnit: 'U',
      quantityPerPackage: 100,
      substances: ['botulinum_toxin'],
    },
    opts,
  );
  // Lot cost per stock unit: R$ 8,90 per U.
  const lot = await call<{ id: string }>(
    h,
    'stock.lots.receive',
    {
      productId: product.id,
      code: 'TX-1',
      expiresOn: shift(today, 300),
      packages: 1,
      unitCost: { amountCents: 890, currency: 'BRL' },
    },
    opts,
  );

  // Hourly costs: unit defaults for professionals and rooms.
  for (const [kind, cents] of [
    ['professional', 12000],
    ['room', 4000],
  ] as const) {
    await call(
      h,
      'finance.rates.create',
      { kind, hourlyCostCents: cents, currency: 'BRL', effectiveFrom: shift(today, -60) },
      { session: fin, tenant: c.tenant },
    );
  }

  const patientId = (
    await call<{ id: string }>(
      h,
      'patients.create',
      { fullName: 'Carla Mendes', responsibleProfessionalId: pro.userId },
      { session: rec, tenant: c.tenant },
    )
  ).id;
  const proOpts = { session: pro, tenant: c.tenant };
  const sessionId = (
    await call<{ id: string }>(
      h,
      'sessions.create',
      { patientId, procedureId: toxin.id, startsAt: new Date(now.getTime() - HOUR).toISOString() },
      proOpts,
    )
  ).id;
  await call(h, 'sessions.status', { sessionId, status: 'in_progress' }, proOpts);
  await call(
    h,
    'records.create',
    {
      sessionId,
      transcript: '',
      applications: [
        {
          id: crypto.randomUUID(),
          productKind: 'toxin',
          region: { id: 'glabella', side: 'midline' },
          quantity: { value: 8, unit: 'U' },
          lot: { code: 'TX-1' },
        },
      ],
      unparsedFragments: [],
      warnings: [],
    },
    proOpts,
  );
  await call(h, 'sessions.status', { sessionId, status: 'completed' }, proOpts);
  // The session took 45 minutes.
  await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.execute(
      sql`update treatment_sessions set started_at = completed_at - interval '45 minutes' where id = ${sessionId}`,
    ),
  );

  const ago = (ms: number) => new Date(now.getTime() - ms);
  const charges = {
    session: await seedCharge(h, c.orgId, {
      clinicId: c.clinicId,
      amountCents: 50000,
      status: 'partially_refunded',
      paidAt: ago(HOUR / 2),
      expiresAt: ago(-3 * DAY),
      method: 'pix',
      providerFeeCents: 1500,
      applicationFeeCents: 500,
      refundedCents: 5000,
      patientId,
      sourceType: 'treatment_session',
      sourceId: sessionId,
      description: 'Toxina botulínica',
    }),
    sul: await seedCharge(h, c.orgId, {
      clinicId: sul,
      amountCents: 20000,
      status: 'paid',
      paidAt: ago(HOUR / 2),
      expiresAt: ago(-3 * DAY),
      method: 'card',
      installments: 3,
      payerName: 'Bruna Alves',
    }),
    usd: await seedCharge(h, c.orgId, {
      clinicId: c.clinicId,
      amountCents: 10000,
      currency: 'USD',
      status: 'paid',
      paidAt: ago(HOUR / 2),
      expiresAt: ago(-3 * DAY),
      method: 'card',
      payerName: 'John Smith',
    }),
    overdue10: await seedCharge(h, c.orgId, {
      clinicId: c.clinicId,
      amountCents: 30000,
      status: 'pending',
      expiresAt: ago(10 * DAY),
      patientId,
      description: 'Bioestimulador — 1ª sessão',
    }),
    overdue40: await seedCharge(h, c.orgId, {
      clinicId: c.clinicId,
      amountCents: 12000,
      status: 'expired',
      expiresAt: ago(40 * DAY),
      patientId,
      description: 'Retorno',
    }),
    upcoming: await seedCharge(h, c.orgId, {
      clinicId: c.clinicId,
      amountCents: 8000,
      status: 'pending',
      expiresAt: ago(-5 * DAY),
      patientId,
      description: 'Peeling',
    }),
  };
  await seedRefund(h, c.orgId, charges.session, 5000, ago(HOUR / 4));
  return {
    c,
    other,
    pro,
    rec,
    fin,
    mgr,
    sul,
    today,
    toxin,
    filler,
    patientId,
    sessionId,
    lotId: lot.id,
    charges,
  };
}
