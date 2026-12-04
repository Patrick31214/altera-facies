import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financeFixture, seedCharge, shift, sqlRows, type FinanceFixture } from './finance-fixture';
import {
  auditCount,
  call,
  createHarness,
  expectCode,
  signIn,
  STRONG_PASSWORD,
  type Harness,
} from './harness';

let h: Harness;
let f: FinanceFixture;
let period: { from: string; to: string };

type Totals = {
  currency: string;
  gross: number;
  refunds: number;
  fees: number;
  net: number;
  netAfterFees: number;
  charges: number;
};
type Group = {
  id: string | null;
  name: string | null;
  currency: string;
  gross: number;
  refunds: number;
  fees: number;
  net: number;
  charges: number;
};
type Revenue = {
  period: { from: string; to: string; granularity: string; allUnits: boolean };
  totals: Totals[];
  series: { bucket: string; currency: string; net: number }[];
  byUnit: Group[];
  byProfessional: Group[];
  byProcedure: Group[];
};
type Amounts = {
  currency: string;
  revenue: number;
  productCost: number;
  professionalTime: number;
  roomTime: number;
  fees: number;
  totalCost: number;
  margin: number;
  marginBp: number | null;
  costPerSession: number;
};
type Costs = {
  procedures: {
    procedureId: string | null;
    name: string | null;
    sessions: number;
    minutes: number;
    currentPrice: { amountCents: number } | null;
    amounts: Amounts[];
    missingProfessionalRate: number;
    missingRoomRate: number;
    untrackedApplications: number;
    missingCostApplications: number;
  }[];
  totals: (Omit<Amounts, 'costPerSession'> & { currency: string })[];
};
type CashFlow = {
  today: string;
  buckets: {
    bucket: string;
    currency: string;
    received: number;
    expectedIn: number;
    paidOut: number;
    expectedOut: number;
    net: number;
    balance: number;
  }[];
  totals: {
    currency: string;
    received: number;
    expectedIn: number;
    paidOut: number;
    expectedOut: number;
    net: number;
    overdueIn: number;
    overdueOut: number;
  }[];
};
type Receivables = {
  items: {
    chargeId: string;
    daysOverdue: number;
    bucket: string;
    href: string;
    amountCents: number;
    patientId: string | null;
    resolution: { id: string; kind: string } | null;
  }[];
  nextCursor: string | null;
  ageing: {
    currency: string;
    current: number;
    d1_30: number;
    d31_60: number;
    count: number;
    overdueCount: number;
  }[];
  cardScheduled: { currency: string; cents: number }[];
};
type Overview = {
  kpis: {
    currency: string;
    revenue: number;
    totalCost: number | null;
    margin: number | null;
    receivablesOpen: number | null;
    receivablesOverdue: number | null;
    expensesPaid: number | null;
  }[];
  insights: { code: string; href: string }[];
  sections: Record<string, boolean>;
};
type Export = {
  filename: string;
  header: string;
  lines: string[];
  nextCursor: string | null;
  separator: string;
};

beforeAll(async () => {
  h = await createHarness('finance_ledger');
  f = await financeFixture(h, 'ledger');
  period = { from: shift(f.today, -10), to: f.today };
});
afterAll(() => h.close());

const fin = () => ({ session: f.fin, tenant: f.c.tenant });

describe('revenue (cash basis, attributed, per currency)', () => {
  it('a unit: the session’s charge goes to its professional and procedure; refunds and fees are kept apart; currencies never mix', async () => {
    const r = await call<Revenue>(h, 'finance.revenue.report', period, fin());
    expect(r.period).toMatchObject({ ...period, granularity: 'day', allUnits: false });
    expect(r.totals).toEqual([
      {
        currency: 'BRL',
        gross: 50000,
        refunds: 5000,
        fees: 2000,
        charges: 1,
        net: 45000,
        netAfterFees: 43000,
      },
      { currency: 'USD', gross: 10000, refunds: 0, fees: 0, charges: 1, net: 10000, netAfterFees: 10000 },
    ]);
    expect(r.byProcedure.find((g) => g.currency === 'BRL')).toMatchObject({
      id: f.toxin.id,
      name: 'Toxina botulínica',
      net: 45000,
    });
    expect(r.byProfessional.find((g) => g.currency === 'BRL')).toMatchObject({
      id: f.pro.userId,
      name: 'Dra. Paula',
    });
    expect(r.byUnit.map((g) => [g.name, g.currency, g.net])).toEqual([
      ['Centro', 'BRL', 45000],
      ['Centro', 'USD', 10000],
    ]);
    expect(r.series).toHaveLength(11 * 2);
    expect(r.series.filter((s) => s.currency === 'BRL').reduce((a, s) => a + s.net, 0)).toBe(45000);
  });

  it('all units together needs an organization-wide grant', async () => {
    const all = await call<Revenue>(h, 'finance.revenue.report', { ...period, allUnits: 'true' }, fin());
    expect(all.totals.find((t) => t.currency === 'BRL')).toMatchObject({ gross: 70000, net: 65000 });
    expect(all.byUnit.map((g) => g.name)).toEqual(['Centro', 'Sul', 'Centro']);
    await expectCode(
      call(
        h,
        'finance.revenue.report',
        { ...period, allUnits: 'true' },
        { session: f.mgr, tenant: f.c.tenant },
      ),
      'permission_denied',
    );
    const unit = await call<Revenue>(h, 'finance.revenue.report', period, {
      session: f.mgr,
      tenant: f.c.tenant,
    });
    expect(unit.totals[0]).toMatchObject({ currency: 'BRL', net: 45000 });
  });

  it('an organization-wide role is offered every unit in its session; a unit role only its own', async () => {
    type Me = { memberships: { organizationId: string; clinics: { id: string; name: string }[] }[] };
    const units = (me: Me) => me.memberships.find((m) => m.organizationId === f.c.orgId)!.clinics.map((c) => c.name);
    expect(units(await call<Me>(h, 'auth.session.get', {}, { session: f.fin }))).toEqual(['Centro', 'Sul']);
    expect(units(await call<Me>(h, 'auth.session.get', {}, { session: f.mgr }))).toEqual(['Centro']);
    // And the server accepts the unit the session offers.
    await call(h, 'finance.revenue.report', period, { session: f.fin, tenant: { orgId: f.c.orgId, clinicId: f.sul } });
  });

  it('default deny: professionals, reception and other organizations see nothing', async () => {
    await expectCode(
      call(h, 'finance.revenue.report', period, { session: f.pro, tenant: f.c.tenant }),
      'permission_denied',
    );
    await expectCode(
      call(h, 'finance.revenue.report', period, { session: f.rec, tenant: f.c.tenant }),
      'permission_denied',
    );
    await expectCode(
      call(h, 'finance.costs.report', period, { session: f.rec, tenant: f.c.tenant }),
      'permission_denied',
    );
    await expectCode(
      call(h, 'finance.cashflow.report', period, { session: f.pro, tenant: f.c.tenant }),
      'permission_denied',
    );
    await expectCode(
      call(h, 'finance.revenue.report', period, { session: f.other.owner, tenant: f.c.tenant }),
      'permission_denied',
    );
    const theirs = await call<Revenue>(h, 'finance.revenue.report', period, {
      session: f.other.owner,
      tenant: f.other.tenant,
    });
    expect(theirs.totals).toEqual([]);
  });

  it('validates periods', async () => {
    await expectCode(
      call(h, 'finance.revenue.report', { from: f.today, to: shift(f.today, -1) }, fin()),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'finance.revenue.report',
        { from: shift(f.today, -400), to: f.today, granularity: 'day' },
        fin(),
      ),
      'validation_failed',
    );
    const def = await call<Revenue>(h, 'finance.revenue.report', {}, fin());
    expect(def.period).toMatchObject({ from: `${f.today.slice(0, 8)}01`, to: f.today });
    const year = await call<Revenue>(
      h,
      'finance.revenue.report',
      { from: shift(f.today, -364), to: f.today },
      fin(),
    );
    expect(year.period.granularity).toBe('month');
  });
});

describe('costs and margins per procedure', () => {
  it('products by lot × quantity, time × hourly cost, payment fees; margin and cost per session', async () => {
    const r = await call<Costs>(h, 'finance.costs.report', period, fin());
    const tox = r.procedures.find((p) => p.procedureId === f.toxin.id)!;
    expect(tox).toMatchObject({
      name: 'Toxina botulínica',
      sessions: 1,
      minutes: 45,
      currentPrice: { amountCents: 50000 },
      missingProfessionalRate: 0,
      missingRoomRate: 0,
      untrackedApplications: 0,
      missingCostApplications: 0,
    });
    // 8 U × R$ 8,90 = 71,20; 45 min × R$ 120/h = 90,00; 45 min × R$ 40/h = 30,00; fees 20,00.
    expect(tox.amounts).toEqual([
      {
        currency: 'BRL',
        revenue: 45000,
        productCost: 7120,
        professionalTime: 9000,
        roomTime: 3000,
        fees: 2000,
        totalCost: 21120,
        margin: 23880,
        marginBp: 5307,
        costPerSession: 21120,
      },
    ]);
    expect(r.totals.find((t) => t.currency === 'USD')).toMatchObject({
      revenue: 10000,
      totalCost: 0,
      marginBp: 10000,
    });
  });

  it('a professional’s own hourly cost wins over the unit default from its effective date', async () => {
    const rate = await call<{ id: string }>(
      h,
      'finance.rates.create',
      {
        kind: 'professional',
        subjectId: f.pro.userId,
        hourlyCostCents: 20000,
        currency: 'BRL',
        effectiveFrom: shift(f.today, -1),
      },
      fin(),
    );
    let tox = (await call<Costs>(h, 'finance.costs.report', period, fin())).procedures.find(
      (p) => p.procedureId === f.toxin.id,
    )!;
    expect(tox.amounts[0]).toMatchObject({ professionalTime: 15000, totalCost: 27120 });
    await call(h, 'finance.rates.archive', { rateId: rate.id, reason: 'valor lançado errado' }, fin());
    tox = (await call<Costs>(h, 'finance.costs.report', period, fin())).procedures.find(
      (p) => p.procedureId === f.toxin.id,
    )!;
    expect(tox.amounts[0]).toMatchObject({ professionalTime: 9000 });
  });
});

describe('receivables and ageing', () => {
  it('open charges by due date with ageing buckets and the exact charge page', async () => {
    const r = await call<Receivables>(
      h,
      'finance.receivables.list',
      {},
      { session: f.rec, tenant: f.c.tenant },
    );
    expect(r.items.map((i) => [i.chargeId, i.daysOverdue, i.bucket])).toEqual([
      [f.charges.overdue40, 40, 'd31_60'],
      [f.charges.overdue10, 10, 'd1_30'],
      [f.charges.upcoming, 0, 'current'],
    ]);
    expect(r.items[0]!.href).toBe(`/financeiro/recebimentos/cobrancas/${f.charges.overdue40}`);
    expect(r.items[0]!.patientId).toBe(f.patientId);
    expect(r.ageing).toEqual([
      {
        currency: 'BRL',
        current: 8000,
        d1_30: 30000,
        d31_60: 12000,
        d61_90: 0,
        d90_plus: 0,
        count: 3,
        overdueCount: 2,
      },
    ]);
    const page = await call<Receivables>(
      h,
      'finance.receivables.list',
      { limit: 2 },
      { session: f.rec, tenant: f.c.tenant },
    );
    expect(page.items).toHaveLength(2);
    const next = await call<Receivables>(
      h,
      'finance.receivables.list',
      { limit: 2, cursor: page.nextCursor! },
      { session: f.rec, tenant: f.c.tenant },
    );
    expect(next.items.map((i) => i.chargeId)).toEqual([f.charges.upcoming]);
    expect(next.nextCursor).toBeNull();
    expect(
      (await call<Receivables>(h, 'finance.receivables.list', { bucket: 'd1_30' }, fin())).items.map(
        (i) => i.chargeId,
      ),
    ).toEqual([f.charges.overdue10]);
    expect(
      (await call<Receivables>(h, 'finance.receivables.list', { overdueDays: 20 }, fin())).items.map(
        (i) => i.chargeId,
      ),
    ).toEqual([f.charges.overdue40]);
    expect(
      (await call<Receivables>(h, 'finance.receivables.list', { patientId: f.patientId }, fin())).items,
    ).toHaveLength(3);
    // Sul has none.
    expect(
      (
        await call<Receivables>(
          h,
          'finance.receivables.list',
          {},
          { session: f.fin, tenant: { orgId: f.c.orgId, clinicId: f.sul } },
        )
      ).items,
    ).toEqual([]);
    await expectCode(
      call(h, 'finance.receivables.list', {}, { session: f.pro, tenant: f.c.tenant }),
      'permission_denied',
    );
  });

  it('a settlement is sensitive, audited, reversible (soft delete) and restorable', async () => {
    await expectCode(
      call(
        h,
        'finance.receivables.resolve',
        {
          chargeId: f.charges.overdue40,
          kind: 'uncollectible',
          settledOn: f.today,
          reason: 'paciente não localizada',
        },
        { session: f.rec, tenant: f.c.tenant },
      ),
      'permission_denied',
    );
    await expectCode(
      call(
        h,
        'finance.receivables.resolve',
        {
          chargeId: f.charges.overdue40,
          kind: 'paid_outside',
          settledOn: f.today,
          reason: 'pagou na recepção',
        },
        fin(),
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'finance.receivables.resolve',
        {
          chargeId: f.charges.overdue40,
          kind: 'uncollectible',
          method: 'cash',
          settledOn: f.today,
          reason: 'x y z',
        },
        fin(),
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'finance.receivables.resolve',
        {
          chargeId: f.charges.overdue40,
          kind: 'uncollectible',
          settledOn: shift(f.today, 1),
          reason: 'paciente não localizada',
        },
        fin(),
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'finance.receivables.resolve',
        { chargeId: f.charges.sul, kind: 'uncollectible', settledOn: f.today, reason: 'já paga' },
        fin(),
      ),
      'invalid_state',
    );
    await expectCode(
      call(
        h,
        'finance.receivables.resolve',
        { chargeId: f.charges.overdue40, kind: 'uncollectible', settledOn: f.today, reason: 'outra org' },
        { session: f.other.owner, tenant: f.other.tenant },
      ),
      'not_found',
    );
    const w = await call<{ id: string; kind: string }>(
      h,
      'finance.receivables.resolve',
      {
        chargeId: f.charges.overdue40,
        kind: 'uncollectible',
        settledOn: f.today,
        reason: 'paciente não localizada',
      },
      fin(),
    );
    expect(w.kind).toBe('uncollectible');
    await expectCode(
      call(
        h,
        'finance.receivables.resolve',
        { chargeId: f.charges.overdue40, kind: 'not_owed', settledOn: f.today, reason: 'de novo' },
        fin(),
      ),
      'already_exists',
    );
    expect((await call<Receivables>(h, 'finance.receivables.list', {}, fin())).items).toHaveLength(2);
    const resolved = await call<Receivables>(h, 'finance.receivables.list', { state: 'resolved' }, fin());
    expect(resolved.items.map((i) => [i.chargeId, i.resolution?.kind, i.daysOverdue])).toEqual([
      [f.charges.overdue40, 'uncollectible', 0],
    ]);
    const audit = await sqlRows<{ before: unknown; after: { kind: string }; reason: string }>(
      h,
      sql`select before, after, reason from audit_events where action = 'finance.receivables.resolve' and target_id = ${f.charges.overdue40}`,
    );
    expect(audit[0]).toMatchObject({
      reason: 'paciente não localizada',
      before: { status: 'expired' },
      after: { kind: 'uncollectible', amountCents: 12000 },
    });

    await call(
      h,
      'finance.receivables.reopen',
      { resolutionId: w.id, reason: 'paciente voltou a ter contato' },
      fin(),
    );
    expect((await call<Receivables>(h, 'finance.receivables.list', {}, fin())).items).toHaveLength(3);
    // Reopening twice is a no-op; the row still exists (soft delete).
    await call(h, 'finance.receivables.reopen', { resolutionId: w.id, reason: 'de novo' }, fin());
    expect(
      (
        await sqlRows<{ deleted_at: Date | null; deletion_reason: string }>(
          h,
          sql`select deleted_at, deletion_reason from finance_receivable_resolutions where id = ${w.id}`,
        )
      )[0],
    ).toMatchObject({ deletion_reason: 'paciente voltou a ter contato' });
    await call(h, 'finance.receivables.restore_resolution', { resolutionId: w.id }, fin());
    await call(h, 'finance.receivables.restore_resolution', { resolutionId: w.id }, fin());
    expect((await call<Receivables>(h, 'finance.receivables.list', {}, fin())).items).toHaveLength(2);
    // The repeated calls are no-ops, still audited.
    expect(await auditCount(h, { action: 'finance.receivables.reopen' })).toBe(2);
    expect(await auditCount(h, { action: 'finance.receivables.restore_resolution' })).toBe(2);
    await expectCode(
      call(
        h,
        'finance.receivables.reopen',
        { resolutionId: crypto.randomUUID(), reason: 'não existe' },
        fin(),
      ),
      'not_found',
    );
  });

  it('restoring is refused while another settlement is active', async () => {
    const w = await call<{ id: string }>(
      h,
      'finance.receivables.resolve',
      { chargeId: f.charges.upcoming, kind: 'not_owed', settledOn: f.today, reason: 'cobrança duplicada' },
      fin(),
    );
    await call(h, 'finance.receivables.reopen', { resolutionId: w.id, reason: 'era devida' }, fin());
    const again = await call<{ id: string }>(
      h,
      'finance.receivables.resolve',
      {
        chargeId: f.charges.upcoming,
        kind: 'not_owed',
        settledOn: f.today,
        reason: 'cobrança duplicada mesmo',
      },
      fin(),
    );
    await expectCode(
      call(h, 'finance.receivables.restore_resolution', { resolutionId: w.id }, fin()),
      'already_exists',
    );
    await call(h, 'finance.receivables.reopen', { resolutionId: again.id, reason: 'era devida, sim' }, fin());
  });

  it('paid outside counts as revenue and as cash received on the settlement day', async () => {
    const before = await call<Revenue>(h, 'finance.revenue.report', period, fin());
    await call(
      h,
      'finance.receivables.resolve',
      {
        chargeId: f.charges.overdue10,
        kind: 'paid_outside',
        method: 'pix',
        settledOn: f.today,
        reason: 'Pix direto na conta da clínica',
      },
      fin(),
    );
    const after = await call<Revenue>(h, 'finance.revenue.report', period, fin());
    expect(after.totals[0]!.gross - before.totals[0]!.gross).toBe(30000);
    expect(after.byProcedure.find((g) => g.id === null && g.currency === 'BRL')?.gross).toBe(30000);
  });
});

describe('cash flow', () => {
  it('received, paid out (fees, refunds, expenses) and expected, with overdue apart; units see their own expenses', async () => {
    const opts = fin();
    await call(
      h,
      'finance.expenses.create',
      {
        category: 'rent',
        description: 'Aluguel',
        amountCents: 300000,
        currency: 'BRL',
        dueOn: shift(f.today, -2),
        paidOn: shift(f.today, -2),
      },
      opts,
    );
    await call(
      h,
      'finance.expenses.create',
      {
        category: 'supplies',
        description: 'Seringas e agulhas',
        amountCents: 50000,
        currency: 'BRL',
        dueOn: shift(f.today, -5),
      },
      opts,
    );
    await call(
      h,
      'finance.expenses.create',
      {
        category: 'software',
        description: 'Sistema de prontuário',
        amountCents: 10000,
        currency: 'BRL',
        dueOn: shift(f.today, 3),
        allUnits: 'true',
      },
      opts,
    );
    const window = { from: shift(f.today, -10), to: shift(f.today, 10) };
    const r = await call<CashFlow>(h, 'finance.cashflow.report', window, opts);
    expect(r.today).toBe(f.today);
    // Received: the session charge 500,00 + Pix outside 300,00; out: fees 20,00 + refund 50,00 + rent 3.000,00.
    expect(r.totals).toEqual([
      {
        currency: 'BRL',
        received: 80000,
        expectedIn: 8000,
        paidOut: 307000,
        expectedOut: 0,
        net: -219000,
        overdueIn: 0,
        overdueOut: 50000,
      },
      {
        currency: 'USD',
        received: 10000,
        expectedIn: 0,
        paidOut: 0,
        expectedOut: 0,
        net: 10000,
        overdueIn: 0,
        overdueOut: 0,
      },
    ]);
    const brl = r.buckets.filter((b) => b.currency === 'BRL');
    expect(brl).toHaveLength(21);
    expect(brl.at(-1)!.balance).toBe(-219000);
    const all = await call<CashFlow>(h, 'finance.cashflow.report', { ...window, allUnits: 'true' }, opts);
    expect(all.totals[0]).toMatchObject({ received: 100000, expectedOut: 10000 });
  });

  it('card installments reach the clinic part by part when the clinic says so', async () => {
    await call(
      h,
      'finance.settings.update',
      { cardSettlement: 'per_installment' },
      { session: f.fin, tenant: { orgId: f.c.orgId } },
    );
    const r = await call<CashFlow>(
      h,
      'finance.cashflow.report',
      { from: shift(f.today, -10), to: shift(f.today, 70), allUnits: 'true', granularity: 'week' },
      fin(),
    );
    const brl = r.totals.find((t) => t.currency === 'BRL')!;
    // The Sul card charge (200,00 in 3×) is now expected in two of its parts within the window (D+30, D+60).
    expect(brl.received).toBe(80000);
    expect(brl.expectedIn).toBe(8000 + 6667 + 6667);
    const rec = await call<Receivables>(h, 'finance.receivables.list', { allUnits: 'true' }, fin());
    expect(rec.cardScheduled).toEqual([{ currency: 'BRL', cents: 20000 }]);
    await call(
      h,
      'finance.settings.update',
      { cardSettlement: 'upfront' },
      { session: f.fin, tenant: { orgId: f.c.orgId } },
    );
  });
});

describe('overview and insights', () => {
  it('KPIs per currency, sections by permission, insights pointing to the exact place', async () => {
    const o = await call<Overview>(h, 'finance.overview.get', period, fin());
    const brl = o.kpis.find((k) => k.currency === 'BRL')!;
    expect(brl).toMatchObject({
      revenue: 75000,
      expensesPaid: 300000,
      receivablesOpen: 8000,
      receivablesOverdue: 0,
    });
    expect(brl.totalCost).toBe(21120);
    expect(o.sections).toMatchObject({ costs: true, cashFlow: true, receivables: true });
    const codes = o.insights.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['overdue_expenses', 'procedure_without_price']));
    expect(codes).not.toContain('overdue_receivables');
    expect(o.insights.find((i) => i.code === 'procedure_without_price')?.href).toBe(
      `/financeiro/precos?procedimento=${f.filler.id}`,
    );
    // A unit manager sees costs but not the organization's pricing.
    const m = await call<Overview>(h, 'finance.overview.get', period, { session: f.mgr, tenant: f.c.tenant });
    expect(m.insights.some((i) => i.code === 'procedure_without_price')).toBe(false);
    await expectCode(
      call(h, 'finance.overview.get', period, { session: f.rec, tenant: f.c.tenant }),
      'permission_denied',
    );
  });
});

describe('patient finance (record tab)', () => {
  type Summary = {
    totals: {
      currency: string;
      charged: number;
      paid: number;
      refunded: number;
      paidOutside: number;
      writtenOff: number;
      open: number;
      overdue: number;
    }[];
    charges: {
      id: string;
      open: boolean;
      daysOverdue: number;
      href: string;
      resolution: { kind: string } | null;
    }[];
  };
  it('charges, payments, refunds, settlements and what is still owed; own patients for professionals', async () => {
    const s = await call<Summary>(
      h,
      'finance.patient.summary',
      { patientId: f.patientId },
      { session: f.pro, tenant: f.c.tenant },
    );
    expect(s.totals).toEqual([
      {
        currency: 'BRL',
        charged: 100000,
        paid: 50000,
        refunded: 5000,
        paidOutside: 30000,
        writtenOff: 12000,
        open: 8000,
        overdue: 0,
      },
    ]);
    expect(s.charges.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        f.charges.session,
        f.charges.overdue10,
        f.charges.overdue40,
        f.charges.upcoming,
      ]),
    );
    expect(s.charges.find((c) => c.id === f.charges.upcoming)).toMatchObject({
      open: true,
      href: `/financeiro/recebimentos/cobrancas/${f.charges.upcoming}`,
    });
    const other = await call<{ id: string }>(
      h,
      'patients.create',
      { fullName: 'Outra Paciente' },
      { session: f.rec, tenant: f.c.tenant },
    );
    await expectCode(
      call(h, 'finance.patient.summary', { patientId: other.id }, { session: f.pro, tenant: f.c.tenant }),
      'permission_denied',
    );
    expect(
      (
        await call<Summary>(
          h,
          'finance.patient.summary',
          { patientId: other.id },
          { session: f.rec, tenant: f.c.tenant },
        )
      ).totals,
    ).toEqual([]);
    expect(await auditCount(h, { action: 'finance.patient.summary' })).toBeGreaterThanOrEqual(2);
  });
});

describe('CSV export', () => {
  it('pages through the ledger with keyset cursors, in the reader’s language, audited', async () => {
    const first = await call<Export>(
      h,
      'finance.export.page',
      { ...period, kind: 'revenue', limit: 2 },
      fin(),
    );
    expect(first.filename).toBe(`receitas_${period.from}_${period.to}.csv`);
    expect(first.separator).toBe(';');
    expect(first.header.startsWith('Data;Tipo;Cobrança;')).toBe(true);
    expect(first.lines).toHaveLength(2);
    const rest: string[] = [];
    let cursor = first.nextCursor;
    while (cursor) {
      const p = await call<Export>(
        h,
        'finance.export.page',
        { ...period, kind: 'revenue', limit: 2, cursor },
        fin(),
      );
      rest.push(...p.lines);
      cursor = p.nextCursor;
    }
    const all = [...first.lines, ...rest];
    // Payment of the session, its refund, the USD payment and the Pix received outside.
    expect(all).toHaveLength(4);
    const payment = all.find((l) => l.includes(f.charges.session) && l.includes('Pagamento'))!;
    expect(payment).toContain('Dra. Paula');
    expect(payment).toContain('Toxina botulínica');
    expect(payment.trim().endsWith('BRL;500,00;20,00;0,00;480,00')).toBe(true);
    expect(
      all
        .find((l) => l.includes('Estorno'))!
        .trim()
        .endsWith('BRL;0,00;0,00;50,00;-50,00'),
    ).toBe(true);
    expect(all.some((l) => l.includes('Recebido por fora'))).toBe(true);
    expect(all.some((l) => l.includes('USD;100,00'))).toBe(true);
    expect(await auditCount(h, { action: 'finance.export.page' })).toBe(2);
  });

  it('every view exports; each needs the export key and the view’s own key', async () => {
    for (const kind of ['costs', 'cashflow', 'receivables', 'expenses'] as const) {
      const p = await call<Export>(h, 'finance.export.page', { ...period, kind }, fin());
      expect(p.lines.length, kind).toBeGreaterThan(0);
      expect(p.nextCursor).toBeNull();
    }
    const costs = await call<Export>(h, 'finance.export.page', { ...period, kind: 'costs' }, fin());
    expect(costs.lines.find((l) => l.startsWith('Toxina botulínica'))).toContain(';211,20;');
    const exp = await call<Export>(h, 'finance.export.page', { ...period, kind: 'expenses' }, fin());
    expect(exp.lines.map((l) => l.split(';')[2])).toEqual(['Vencida', 'Paga']);
    await expectCode(
      call(
        h,
        'finance.export.page',
        { ...period, kind: 'receivables' },
        { session: f.rec, tenant: f.c.tenant },
      ),
      'permission_denied',
    );
    await expectCode(
      call(h, 'finance.export.page', { ...period, kind: 'revenue' }, { session: f.pro, tenant: f.c.tenant }),
      'permission_denied',
    );
  });
});

describe('a role holding only the revenue key', () => {
  it('sees revenue and nothing else: no costs, receivables, expenses, pricing or export', async () => {
    const role = await call<{ id: string }>(
      h,
      'team.role.create',
      {
        name: 'Somente receitas',
        permissions: [{ permissionKey: 'finance.revenue.read', scopeType: 'clinic' }],
      },
      { session: f.c.owner, tenant: { orgId: f.c.orgId } },
    );
    const inv = await call<{ link: string }>(
      h,
      'team.invitation.create',
      { email: 'receitas@ledger.test', roleId: role.id, clinicIds: [f.c.clinicId] },
      { session: f.c.owner, tenant: { orgId: f.c.orgId } },
    );
    await call(h, 'auth.invitation.accept', {
      token: /convite\/([\w-]+)/.exec(inv.link)![1]!,
      displayName: 'Vera',
      password: STRONG_PASSWORD,
    });
    const vera = await signIn(h, 'receitas@ledger.test');
    const o = await call<Overview>(h, 'finance.overview.get', period, { session: vera, tenant: f.c.tenant });
    expect(o.sections).toEqual({
      costs: false,
      cashFlow: false,
      receivables: false,
      expenses: false,
      pricing: false,
      settings: false,
      export: false,
    });
    expect(o.insights).toEqual([]);
    expect(o.kpis.find((k) => k.currency === 'BRL')).toMatchObject({
      revenue: 75000,
      totalCost: null,
      margin: null,
      receivablesOpen: null,
      receivablesOverdue: null,
      expensesPaid: null,
    });
    for (const id of [
      'finance.costs.report',
      'finance.cashflow.report',
      'finance.receivables.list',
      'finance.expenses.list',
      'finance.settings.get',
    ]) {
      await expectCode(call(h, id, period, { session: vera, tenant: f.c.tenant }), 'permission_denied');
    }
    await expectCode(
      call(h, 'finance.export.page', { ...period, kind: 'revenue' }, { session: vera, tenant: f.c.tenant }),
      'permission_denied',
    );
    await expectCode(
      call(
        h,
        'finance.revenue.report',
        { ...period, allUnits: 'true' },
        { session: vera, tenant: f.c.tenant },
      ),
      'permission_denied',
    );
    await expectCode(
      call(h, 'finance.revenue.report', period, {
        session: vera,
        tenant: { orgId: f.c.orgId, clinicId: f.sul },
      }),
      'permission_denied',
    );
  });
});

describe('Beauty Plan charges', () => {
  it('are split over the plan’s items in proportion to their prices (to the cent)', async () => {
    const plan = await call<{ id: string }>(
      h,
      'beauty_plans.create',
      {
        patientId: f.patientId,
        title: 'Plano de harmonização',
        items: [
          { title: 'Toxina terço superior', procedureId: f.toxin.id, priceCents: 20000 },
          { title: 'Preenchimento labial', procedureId: f.filler.id, priceCents: 10000 },
        ],
      },
      { session: f.pro, tenant: f.c.tenant },
    );
    const before = await call<Revenue>(h, 'finance.revenue.report', period, fin());
    const now = h.services.now();
    await seedCharge(h, f.c.orgId, {
      clinicId: f.c.clinicId,
      amountCents: 30001,
      status: 'paid',
      paidAt: new Date(now.getTime() - 60_000),
      expiresAt: new Date(now.getTime() + 86_400_000),
      method: 'pix',
      providerFeeCents: 301,
      patientId: f.patientId,
      sourceType: 'beauty_plan',
      sourceId: plan.id,
      description: 'Plano de harmonização',
    });
    const after = await call<Revenue>(h, 'finance.revenue.report', period, fin());
    const delta = (r: Revenue, id: string) =>
      r.byProcedure.find((g) => g.id === id && g.currency === 'BRL')?.gross ?? 0;
    expect(delta(after, f.toxin.id) - delta(before, f.toxin.id)).toBe(20001);
    expect(delta(after, f.filler.id) - delta(before, f.filler.id)).toBe(10000);
    expect(after.byProcedure.find((g) => g.id === f.filler.id)).toMatchObject({
      name: 'Preenchimento labial',
      fees: 100,
    });
    // The professional of the plan is credited.
    const pro = (r: Revenue) =>
      r.byProfessional.find((g) => g.id === f.pro.userId && g.currency === 'BRL')?.gross ?? 0;
    expect(pro(after) - pro(before)).toBe(30001);
    expect(after.totals[0]!.charges - before.totals[0]!.charges).toBe(1);
  });
});
