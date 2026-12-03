import type Anthropic from '@anthropic-ai/sdk';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { financeFixture, shift, sqlRows, type FinanceFixture } from './finance-fixture';
import { auditCount, call, createHarness, expectCode, type Harness } from './harness';

let h: Harness;
let f: FinanceFixture;

type Suggestion = {
  id: string;
  procedureId: string;
  currency: string;
  currentPriceCents: number | null;
  suggestedPriceCents: number;
  costPerSessionCents: number;
  targetMarginBp: number;
  marginAtSuggestedBp: number | null;
  inputs: {
    sessions: number;
    productCents: number;
    timeCents: number;
    feeCents: number;
    estimated: boolean;
    costPlusCents: number;
    demand: { recent: number; previous: number; adjustBp: number };
    band: { minCents: number; maxCents: number } | null;
    roundingMinor: number;
    lookbackDays: number;
  };
  reasons: string[];
  status: string;
  ai: {
    explanation: string;
    refinedPriceCents: number | null;
    model: string | null;
    cost: { amountCents: number; currency: string } | null;
  } | null;
  confirmedPriceCents: number | null;
  decisionNote: string | null;
};
type Pricing = {
  items: {
    procedure: { id: string; name: string; price: { amountCents: number; currency: string } | null };
    band: unknown;
    suggestion: Suggestion | null;
    lastDecision: Suggestion | null;
  }[];
  settings: { targetMarginBp: number; currency: string };
};
type Expense = {
  id: string;
  status: string;
  clinicId: string | null;
  archived: boolean;
  amountCents: number;
  paidOn: string | null;
  deletionReason: string | null;
};

const toolUse = (input: unknown) =>
  ({
    type: 'tool_use',
    id: `tu_${Math.random().toString(36).slice(2)}`,
    name: 'price_explanation',
    input,
    caller: { type: 'direct' },
  }) as unknown as Anthropic.ToolUseBlock;
const orgOnly = () => ({ orgId: f.c.orgId });

beforeAll(async () => {
  h = await createHarness('finance_pricing');
  f = await financeFixture(h, 'pricing');
  for (const [meterKey, unitPriceCents] of [
    ['ai.tokens.input', 2000],
    ['ai.tokens.output', 10_000],
  ] as const) {
    await call(
      h,
      'platform.usage_price.set',
      { meterKey, unitPriceCents, unitCostCents: unitPriceCents / 2, perQuantity: 1_000_000 },
      { session: f.c.founder },
    );
  }
});
afterAll(() => h.close());

describe('finance settings, hourly costs and market bands', () => {
  it('defaults until changed; changes are audited before/after; unit managers only read', async () => {
    const s = await call<{ targetMarginBp: number; currency: string; cardSettlement: string }>(
      h,
      'finance.settings.get',
      {},
      { session: f.mgr, tenant: f.c.tenant },
    );
    expect(s).toMatchObject({ targetMarginBp: 4000, currency: 'BRL', cardSettlement: 'upfront' });
    await expectCode(
      call(h, 'finance.settings.update', { targetMarginBp: 5000 }, { session: f.mgr, tenant: f.c.tenant }),
      'permission_denied',
    );
    await expectCode(
      call(h, 'finance.settings.get', {}, { session: f.rec, tenant: f.c.tenant }),
      'permission_denied',
    );
    const u = await call<{ targetMarginBp: number; overdueAlertDays: number }>(
      h,
      'finance.settings.update',
      { targetMarginBp: 4500, overdueAlertDays: 15 },
      { session: f.fin, tenant: orgOnly() },
    );
    expect(u).toMatchObject({ targetMarginBp: 4500, overdueAlertDays: 15 });
    const again = await call<{ targetMarginBp: number }>(
      h,
      'finance.settings.update',
      { targetMarginBp: 4000 },
      { session: f.fin, tenant: orgOnly() },
    );
    expect(again.targetMarginBp).toBe(4000);
    const audit = await sqlRows<{ before: unknown; after: unknown }>(
      h,
      sql`select before, after from audit_events where action = 'finance.settings.update' order by occurred_at desc limit 1`,
    );
    expect(audit[0]).toEqual({ before: { targetMarginBp: 4500 }, after: { targetMarginBp: 4000 } });
    await expectCode(
      call(h, 'finance.settings.update', { targetMarginBp: 9600 }, { session: f.fin, tenant: orgOnly() }),
      'validation_failed',
    );
  });

  it('hourly costs per unit: one per day and subject, archived and restored, never across units without a grant', async () => {
    type Rate = {
      id: string;
      kind: string;
      subjectName: string | null;
      clinicName: string;
      archived: boolean;
      hourlyCostCents: number;
    };
    const list = await call<{ items: Rate[]; currency: string }>(
      h,
      'finance.rates.list',
      {},
      { session: f.mgr, tenant: f.c.tenant },
    );
    // The organization's currency is the default for a new hourly cost.
    expect(list.currency).toBe('BRL');
    expect(list.items.map((r) => [r.kind, r.hourlyCostCents, r.clinicName])).toEqual(
      expect.arrayContaining([
        ['professional', 12000, 'Centro'],
        ['room', 4000, 'Centro'],
      ]),
    );
    await expectCode(
      call(
        h,
        'finance.rates.create',
        { kind: 'room', hourlyCostCents: 1, currency: 'BRL', effectiveFrom: shift(f.today, -60) },
        { session: f.fin, tenant: f.c.tenant },
      ),
      'already_exists',
    );
    await expectCode(
      call(
        h,
        'finance.rates.create',
        { kind: 'room', hourlyCostCents: 1, currency: 'BRL', effectiveFrom: f.today },
        { session: f.mgr, tenant: f.c.tenant },
      ),
      'permission_denied',
    );
    await expectCode(
      call(
        h,
        'finance.rates.create',
        {
          kind: 'professional',
          subjectId: crypto.randomUUID(),
          hourlyCostCents: 1,
          currency: 'BRL',
          effectiveFrom: f.today,
        },
        { session: f.fin, tenant: f.c.tenant },
      ),
      'validation_failed',
    );
    const own = await call<Rate>(
      h,
      'finance.rates.create',
      {
        kind: 'professional',
        subjectId: f.pro.userId,
        hourlyCostCents: 15000,
        currency: 'BRL',
        effectiveFrom: f.today,
        notes: 'pró-labore',
      },
      { session: f.fin, tenant: f.c.tenant },
    );
    expect(own).toMatchObject({ subjectName: 'Dra. Paula', clinicName: 'Centro', archived: false });
    expect(
      (
        await call<Rate>(
          h,
          'finance.rates.update',
          { rateId: own.id, hourlyCostCents: 16000 },
          { session: f.fin, tenant: f.c.tenant },
        )
      ).hourlyCostCents,
    ).toBe(16000);
    await call(
      h,
      'finance.rates.archive',
      { rateId: own.id, reason: 'definido por engano' },
      { session: f.fin, tenant: f.c.tenant },
    );
    expect(
      (
        await call<{ items: Rate[] }>(
          h,
          'finance.rates.list',
          { archived: 'true' },
          { session: f.fin, tenant: f.c.tenant },
        )
      ).items.map((r) => r.id),
    ).toContain(own.id);
    expect(
      (
        await call<Rate>(
          h,
          'finance.rates.restore',
          { rateId: own.id },
          { session: f.fin, tenant: f.c.tenant },
        )
      ).archived,
    ).toBe(false);
    await call(
      h,
      'finance.rates.archive',
      { rateId: own.id, reason: 'definido por engano' },
      { session: f.fin, tenant: f.c.tenant },
    );
    expect(await auditCount(h, { action: 'finance.rates.archive' })).toBe(2);
  });

  it('market bands: currency of the procedure, archived and restored', async () => {
    type Band = {
      procedureId: string;
      targetMarginBp: number | null;
      market: { minCents: number; maxCents: number; currency: string } | null;
    };
    await expectCode(
      call(
        h,
        'finance.pricing.band_set',
        {
          procedureId: f.toxin.id,
          targetMarginBp: null,
          market: { minCents: 1, maxCents: 2, currency: 'USD' },
        },
        { session: f.fin, tenant: orgOnly() },
      ),
      'currency_mismatch',
    );
    await expectCode(
      call(
        h,
        'finance.pricing.band_set',
        {
          procedureId: f.toxin.id,
          targetMarginBp: null,
          market: { minCents: 3, maxCents: 2, currency: 'BRL' },
        },
        { session: f.fin, tenant: orgOnly() },
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'finance.pricing.band_set',
        { procedureId: f.toxin.id, targetMarginBp: 5000, market: null },
        { session: f.mgr, tenant: f.c.tenant },
      ),
      'permission_denied',
    );
    const b = await call<Band>(
      h,
      'finance.pricing.band_set',
      {
        procedureId: f.toxin.id,
        targetMarginBp: null,
        market: { minCents: 40000, maxCents: 60000, currency: 'BRL' },
        notes: 'concorrência do bairro',
      },
      { session: f.fin, tenant: orgOnly() },
    );
    expect(b.market).toEqual({ minCents: 40000, maxCents: 60000, currency: 'BRL' });
    await expectCode(
      call(
        h,
        'finance.pricing.band_restore',
        { procedureId: f.toxin.id },
        { session: f.fin, tenant: orgOnly() },
      ),
      'already_exists',
    );
    await call(
      h,
      'finance.pricing.band_archive',
      { procedureId: f.toxin.id, reason: 'pesquisa desatualizada' },
      { session: f.fin, tenant: orgOnly() },
    );
    await expectCode(
      call(
        h,
        'finance.pricing.band_archive',
        { procedureId: f.toxin.id, reason: 'de novo' },
        { session: f.fin, tenant: orgOnly() },
      ),
      'not_found',
    );
    expect(
      (
        await call<Band>(
          h,
          'finance.pricing.band_restore',
          { procedureId: f.toxin.id },
          { session: f.fin, tenant: orgOnly() },
        )
      ).market?.minCents,
    ).toBe(40000);
    await call(
      h,
      'finance.pricing.band_archive',
      { procedureId: f.toxin.id, reason: 'sem faixa por enquanto' },
      { session: f.fin, tenant: orgOnly() },
    );
    await expectCode(
      call(
        h,
        'finance.pricing.band_restore',
        { procedureId: f.filler.id },
        { session: f.fin, tenant: orgOnly() },
      ),
      'not_found',
    );
  });
});

describe('expenses (manual, soft delete, audited)', () => {
  it('records, lists by status, marks paid with before/after, archives with a reason and restores', async () => {
    const opts = { session: f.fin, tenant: f.c.tenant };
    const e = await call<Expense>(
      h,
      'finance.expenses.create',
      {
        category: 'rent',
        description: 'Aluguel dezembro',
        supplier: 'Imobiliária Centro',
        amountCents: 450000,
        currency: 'BRL',
        dueOn: shift(f.today, -1),
      },
      opts,
    );
    expect(e).toMatchObject({ status: 'overdue', clinicId: f.c.clinicId, archived: false });
    const org = await call<Expense>(
      h,
      'finance.expenses.create',
      {
        category: 'software',
        description: 'Licenças',
        amountCents: 9900,
        currency: 'BRL',
        dueOn: shift(f.today, 5),
        allUnits: 'true',
      },
      opts,
    );
    expect(org).toMatchObject({ clinicId: null, status: 'open' });
    await expectCode(
      call(
        h,
        'finance.expenses.create',
        {
          category: 'rent',
          description: 'Futuro',
          amountCents: 1,
          currency: 'BRL',
          dueOn: f.today,
          paidOn: shift(f.today, 1),
        },
        opts,
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'finance.expenses.create',
        { category: 'rent', description: 'Zero', amountCents: 0, currency: 'BRL', dueOn: f.today },
        opts,
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'finance.expenses.create',
        {
          category: 'rent',
          description: 'Outra unidade',
          amountCents: 1,
          currency: 'BRL',
          dueOn: f.today,
          clinicId: f.sul,
        },
        { session: f.mgr, tenant: f.c.tenant },
      ),
      'permission_denied',
    );
    await expectCode(
      call(
        h,
        'finance.expenses.create',
        {
          category: 'rent',
          description: 'Unidade alheia',
          amountCents: 1,
          currency: 'BRL',
          dueOn: f.today,
          clinicId: f.other.clinicId,
        },
        opts,
      ),
      'validation_failed',
    );
    await expectCode(
      call(h, 'finance.expenses.list', {}, { session: f.rec, tenant: f.c.tenant }),
      'permission_denied',
    );

    const overdue = await call<{
      items: Expense[];
      currency: string;
      totals: { currency: string; amountCents: number; count: number }[];
    }>(h, 'finance.expenses.list', { status: 'overdue' }, opts);
    expect(overdue.items.map((x) => x.id)).toEqual([e.id]);
    expect(overdue.currency).toBe('BRL');
    expect(overdue.totals).toEqual([{ currency: 'BRL', amountCents: 450000, count: 1 }]);
    // The unit view leaves out the organization's own expenses.
    expect(
      (await call<{ items: Expense[] }>(h, 'finance.expenses.list', {}, opts)).items.map((x) => x.id),
    ).not.toContain(org.id);
    expect(
      (
        await call<{ items: Expense[] }>(
          h,
          'finance.expenses.list',
          { allUnits: 'true', status: 'open' },
          opts,
        )
      ).items.map((x) => x.id),
    ).toEqual([org.id]);
    await expectCode(
      call(h, 'finance.expenses.get', { expenseId: org.id }, { session: f.mgr, tenant: f.c.tenant }),
      'permission_denied',
    );

    const paid = await call<Expense>(
      h,
      'finance.expenses.update',
      { expenseId: e.id, paidOn: f.today, notes: 'Pago via Pix' },
      opts,
    );
    expect(paid).toMatchObject({ status: 'paid', paidOn: f.today });
    const audit = await sqlRows<{ before: unknown; after: unknown }>(
      h,
      sql`select before, after from audit_events where action = 'finance.expenses.update' and target_id = ${e.id}`,
    );
    expect(audit[0]).toEqual({
      before: { paidOn: null, notes: null },
      after: { paidOn: f.today, notes: 'Pago via Pix' },
    });
    expect((await call<Expense>(h, 'finance.expenses.update', { expenseId: e.id }, opts)).status).toBe(
      'paid',
    );
    expect(
      (
        await call<{ items: Expense[] }>(
          h,
          'finance.expenses.list',
          { status: 'paid', from: shift(f.today, -1), to: f.today, category: 'rent' },
          opts,
        )
      ).items.map((x) => x.id),
    ).toEqual([e.id]);

    await expectCode(
      call(h, 'finance.expenses.archive', { expenseId: e.id, reason: 'x' }, opts),
      'validation_failed',
    );
    await call(h, 'finance.expenses.archive', { expenseId: e.id, reason: 'lançada em duplicidade' }, opts);
    await call(h, 'finance.expenses.archive', { expenseId: e.id, reason: 'lançada em duplicidade' }, opts);
    const archived = await call<Expense>(h, 'finance.expenses.get', { expenseId: e.id }, opts);
    expect(archived).toMatchObject({ archived: true, deletionReason: 'lançada em duplicidade' });
    expect(
      (await call<{ items: Expense[] }>(h, 'finance.expenses.list', { status: 'archived' }, opts)).items.map(
        (x) => x.id,
      ),
    ).toEqual([e.id]);
    await expectCode(
      call(h, 'finance.expenses.update', { expenseId: e.id, amountCents: 1 }, opts),
      'invalid_state',
    );
    expect((await call<Expense>(h, 'finance.expenses.restore', { expenseId: e.id }, opts)).archived).toBe(
      false,
    );
    expect((await call<Expense>(h, 'finance.expenses.restore', { expenseId: e.id }, opts)).archived).toBe(
      false,
    );
    await expectCode(call(h, 'finance.expenses.get', { expenseId: crypto.randomUUID() }, opts), 'not_found');
    // Nothing is ever hard-deleted.
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute(sql`delete from finance_expenses where id = ${e.id}`).then(
        () => 'deleted',
        (err: Error & { cause?: Error }) => (err.cause ?? err).message,
      ),
    );
    expect(raw).not.toBe('deleted');
  });

  it('paging is stable (keyset)', async () => {
    const opts = { session: f.fin, tenant: f.c.tenant };
    for (let i = 0; i < 3; i++)
      await call(
        h,
        'finance.expenses.create',
        {
          category: 'marketing',
          description: `Campanha ${i}`,
          amountCents: 1000 + i,
          currency: 'BRL',
          dueOn: shift(f.today, -10),
        },
        opts,
      );
    const p1 = await call<{ items: Expense[]; nextCursor: string | null }>(
      h,
      'finance.expenses.list',
      { category: 'marketing', limit: 2 },
      opts,
    );
    const p2 = await call<{ items: Expense[]; nextCursor: string | null }>(
      h,
      'finance.expenses.list',
      { category: 'marketing', limit: 2, cursor: p1.nextCursor! },
      opts,
    );
    expect([...p1.items, ...p2.items].map((x) => x.amountCents).sort()).toEqual([1000, 1001, 1002]);
    expect(p2.nextCursor).toBeNull();
  });
});

describe('Smart Pricing', () => {
  let tox: Suggestion;
  let fill: Suggestion;

  it('the engine proposes from real costs, target margin and demand; estimates when there are no sessions', async () => {
    await expectCode(
      call(h, 'finance.pricing.suggest', {}, { session: f.mgr, tenant: f.c.tenant }),
      'permission_denied',
    );
    const out = await call<{ items: Suggestion[] }>(
      h,
      'finance.pricing.suggest',
      {},
      { session: f.fin, tenant: orgOnly() },
    );
    tox = out.items.find((s) => s.procedureId === f.toxin.id)!;
    fill = out.items.find((s) => s.procedureId === f.filler.id)!;
    // Cost per session 211,20 (products 71,20 + time 120,00 + fees 20,00); 40% → 352,00; demand +5% → 369,60 → 370,00.
    expect(tox).toMatchObject({
      currency: 'BRL',
      currentPriceCents: 50000,
      costPerSessionCents: 21120,
      targetMarginBp: 4000,
      suggestedPriceCents: 37000,
      marginAtSuggestedBp: 4292,
      status: 'open',
    });
    expect(tox.inputs).toEqual({
      sessions: 1,
      productCents: 7120,
      timeCents: 12000,
      feeCents: 2000,
      estimated: false,
      costPlusCents: 35200,
      demand: { recent: 1, previous: 0, adjustBp: 500 },
      band: null,
      roundingMinor: 100,
      lookbackDays: 90,
    });
    expect(tox.reasons).toEqual(['demand_up', 'decrease']);
    // No sessions yet: 60 min at the unit's default hourly costs (120 + 40) = 160,00 → 266,67 → 267,00.
    expect(fill).toMatchObject({
      currentPriceCents: null,
      costPerSessionCents: 16000,
      suggestedPriceCents: 26700,
    });
    expect(fill.inputs.estimated).toBe(true);
    expect(fill.reasons).toEqual(['cost_estimated', 'price_missing']);
    expect(await auditCount(h, { action: 'finance.pricing.suggest', outcome: 'success' })).toBe(1);
    expect(await auditCount(h, { action: 'finance.pricing.suggest', outcome: 'denied' })).toBe(1);
  });

  it('a market band and a target margin of the procedure steer it; a new run supersedes the open one', async () => {
    await call(
      h,
      'finance.pricing.band_set',
      {
        procedureId: f.toxin.id,
        targetMarginBp: 3000,
        market: { minCents: 40000, maxCents: 60000, currency: 'BRL' },
      },
      { session: f.fin, tenant: orgOnly() },
    );
    const s = (
      await call<{ items: Suggestion[] }>(
        h,
        'finance.pricing.suggest',
        { procedureId: f.toxin.id },
        { session: f.fin, tenant: orgOnly() },
      )
    ).items[0]!;
    expect(s).toMatchObject({
      targetMarginBp: 3000,
      suggestedPriceCents: 40000,
      reasons: ['demand_up', 'raised_to_market', 'decrease'],
    });
    expect(s.inputs.band).toEqual({ minCents: 40000, maxCents: 60000 });
    const old = await call<{ suggestion: Suggestion }>(
      h,
      'finance.pricing.get',
      { suggestionId: tox.id },
      { session: f.fin, tenant: orgOnly() },
    );
    expect(old.suggestion.status).toBe('superseded');
    tox = s;
    const list = await call<Pricing>(h, 'finance.pricing.list', {}, { session: f.fin, tenant: orgOnly() });
    expect(list.items.find((i) => i.procedure.id === f.toxin.id)?.suggestion?.id).toBe(s.id);
    expect(list.settings).toMatchObject({ targetMarginBp: 4000, currency: 'BRL' });
    await expectCode(
      call(
        h,
        'finance.pricing.suggest',
        { procedureId: crypto.randomUUID() },
        { session: f.fin, tenant: orgOnly() },
      ),
      'not_found',
    );
    await expectCode(
      call(h, 'finance.pricing.list', {}, { session: f.mgr, tenant: f.c.tenant }),
      'permission_denied',
    );
  });

  it('the AI explains only when asked: minimised prompt, metered, refinement bounded, nothing decided', async () => {
    h.ai.push((req) => {
      const prompt = JSON.stringify(req.messages);
      expect(prompt).toContain('Toxina botulínica');
      expect(prompt).not.toContain('Carla');
      return {
        content: [
          toolUse({
            explanation: 'O preço sobe para o piso da faixa de mercado definida pela clínica.',
            refinedPriceCents: 42000,
            factors: ['Faixa de mercado', 'Demanda em alta'],
          }),
        ],
        usage: { inputTokens: 1500, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0 },
      };
    });
    await expectCode(
      call(h, 'finance.pricing.explain', { suggestionId: tox.id }, { session: f.mgr, tenant: f.c.tenant }),
      'permission_denied',
    );
    const s = await call<Suggestion>(
      h,
      'finance.pricing.explain',
      { suggestionId: tox.id },
      { session: f.fin, tenant: orgOnly() },
    );
    expect(s.ai).toMatchObject({ refinedPriceCents: 42000, model: 'scripted-model' });
    expect(s.ai!.explanation).toContain('• Faixa de mercado');
    // 1500 input tokens at R$ 20/M + 400 output at R$ 100/M = 3 + 4 = 7 centavos.
    expect(s.ai!.cost).toEqual({ amountCents: 7, currency: 'BRL' });
    expect(s.status).toBe('open');
    const ledger = await sqlRows<{ meter_key: string; quantity: number }>(
      h,
      sql`select meter_key, quantity from spend_ledger where idempotency_key like 'finance-explain:%' order by meter_key`,
    );
    expect(ledger.map((x) => [x.meter_key, Number(x.quantity)])).toEqual([
      ['ai.tokens.input', 1500],
      ['ai.tokens.output', 400],
    ]);
    // A refinement outside the bounds is discarded; the explanation is kept.
    h.ai.push(() => ({
      content: [
        toolUse({ explanation: 'Sugiro cobrar bem mais que a faixa de mercado.', refinedPriceCents: 90000 }),
      ],
    }));
    expect(
      (
        await call<Suggestion>(
          h,
          'finance.pricing.explain',
          { suggestionId: tox.id },
          { session: f.fin, tenant: orgOnly() },
        )
      ).ai?.refinedPriceCents,
    ).toBeNull();
    h.ai.push(() => ({ content: [], stopReason: 'refusal' }));
    await expectCode(
      call(h, 'finance.pricing.explain', { suggestionId: tox.id }, { session: f.fin, tenant: orgOnly() }),
      'ai_refused',
    );
    h.ai.push(() => ({ content: [toolUse({ explanation: 'curta' })] }));
    await expectCode(
      call(h, 'finance.pricing.explain', { suggestionId: tox.id }, { session: f.fin, tenant: orgOnly() }),
      'ai_unavailable',
    );
    // The Founder's stop works here too.
    await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute(
        sql`insert into spend_kill_switches (id, scope_type, organization_id, reason) values (af_uuidv7(), 'organization', ${f.c.orgId}, 'teste')`,
      ),
    );
    try {
      await expectCode(
        call(h, 'finance.pricing.explain', { suggestionId: tox.id }, { session: f.fin, tenant: orgOnly() }),
        'spend_paused',
      );
    } finally {
      await withContext(h.services.db, { scope: 'system' }, (tx) =>
        tx.execute(
          sql`update spend_kill_switches set released_at = now() where organization_id = ${f.c.orgId}`,
        ),
      );
    }
    // Restore the accepted refinement for the confirmation below.
    h.ai.push(() => ({
      content: [
        toolUse({
          explanation: 'O preço sobe para o piso da faixa de mercado definida pela clínica.',
          refinedPriceCents: 42000,
        }),
      ],
    }));
    tox = await call<Suggestion>(
      h,
      'finance.pricing.explain',
      { suggestionId: tox.id },
      { session: f.fin, tenant: orgOnly() },
    );
  });

  it('a person with both keys confirms (step-up), which changes the procedure’s price with before/after', async () => {
    await expectCode(
      call(h, 'finance.pricing.confirm', { suggestionId: tox.id }, { session: f.fin, tenant: orgOnly() }),
      'permission_denied',
    );
    await expectCode(
      call(
        h,
        'finance.pricing.confirm',
        { suggestionId: tox.id, source: 'custom' },
        { session: f.c.owner, tenant: orgOnly() },
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'finance.pricing.confirm',
        { suggestionId: fill.id, source: 'ai' },
        { session: f.c.owner, tenant: orgOnly() },
      ),
      'invalid_state',
    );
    const done = await call<Suggestion>(
      h,
      'finance.pricing.confirm',
      { suggestionId: tox.id, source: 'ai', note: 'alinhado com a equipe' },
      { session: f.c.owner, tenant: orgOnly() },
    );
    expect(done).toMatchObject({
      status: 'confirmed',
      confirmedPriceCents: 42000,
      decisionNote: 'alinhado com a equipe',
    });
    const proc = await sqlRows<{ price_cents: number; currency: string }>(
      h,
      sql`select price_cents, currency from procedures where id = ${f.toxin.id}`,
    );
    expect(proc[0]).toMatchObject({ currency: 'BRL' });
    expect(Number(proc[0]!.price_cents)).toBe(42000);
    const audit = await sqlRows<{ before: unknown; after: { priceCents: number; source: string } }>(
      h,
      sql`select before, after from audit_events where action = 'finance.pricing.confirm' and target_id = ${f.toxin.id}`,
    );
    expect(audit[0]).toMatchObject({
      before: { priceCents: 50000, currency: 'BRL' },
      after: { priceCents: 42000, source: 'ai' },
    });
    await expectCode(
      call(h, 'finance.pricing.confirm', { suggestionId: tox.id }, { session: f.c.owner, tenant: orgOnly() }),
      'invalid_state',
    );
    await expectCode(
      call(h, 'finance.pricing.explain', { suggestionId: tox.id }, { session: f.fin, tenant: orgOnly() }),
      'invalid_state',
    );
    const list = await call<Pricing>(h, 'finance.pricing.list', {}, { session: f.fin, tenant: orgOnly() });
    expect(list.items.find((i) => i.procedure.id === f.toxin.id)).toMatchObject({
      procedure: { price: { amountCents: 42000 } },
      suggestion: null,
      lastDecision: { id: tox.id },
    });
  });

  it('a suggestion made before the price changed elsewhere is refused; custom prices and dismissals', async () => {
    const s = (
      await call<{ items: Suggestion[] }>(
        h,
        'finance.pricing.suggest',
        { procedureId: f.filler.id },
        { session: f.fin, tenant: orgOnly() },
      )
    ).items[0]!;
    await call(
      h,
      'procedures.update',
      { procedureId: f.filler.id, price: { amountCents: 30000, currency: 'BRL' } },
      { session: f.c.owner, tenant: f.c.tenant },
    );
    await expectCode(
      call(h, 'finance.pricing.confirm', { suggestionId: s.id }, { session: f.c.owner, tenant: orgOnly() }),
      'conflict',
    );
    await expectCode(
      call(
        h,
        'finance.pricing.dismiss',
        { suggestionId: s.id, reason: 'x' },
        { session: f.fin, tenant: orgOnly() },
      ),
      'validation_failed',
    );
    const dismissed = await call<Suggestion>(
      h,
      'finance.pricing.dismiss',
      { suggestionId: s.id, reason: 'preço já revisto pela equipe' },
      { session: f.fin, tenant: orgOnly() },
    );
    expect(dismissed).toMatchObject({ status: 'dismissed', decisionNote: 'preço já revisto pela equipe' });
    await expectCode(
      call(
        h,
        'finance.pricing.dismiss',
        { suggestionId: s.id, reason: 'de novo, não' },
        { session: f.fin, tenant: orgOnly() },
      ),
      'invalid_state',
    );
    const next = (
      await call<{ items: Suggestion[] }>(
        h,
        'finance.pricing.suggest',
        { procedureId: f.filler.id },
        { session: f.fin, tenant: orgOnly() },
      )
    ).items[0]!;
    expect(next.currentPriceCents).toBe(30000);
    const custom = await call<Suggestion>(
      h,
      'finance.pricing.confirm',
      { suggestionId: next.id, source: 'custom', priceCents: 28900 },
      { session: f.c.owner, tenant: orgOnly() },
    );
    expect(custom.confirmedPriceCents).toBe(28900);
    await expectCode(
      call(
        h,
        'finance.pricing.get',
        { suggestionId: crypto.randomUUID() },
        { session: f.fin, tenant: orgOnly() },
      ),
      'not_found',
    );
    await expectCode(
      call(
        h,
        'finance.pricing.get',
        { suggestionId: s.id },
        { session: f.other.owner, tenant: f.other.tenant },
      ),
      'not_found',
    );
  });

  it('prices round in each currency’s minor units', async () => {
    const jpy = await call<{ id: string }>(
      h,
      'procedures.create',
      {
        name: 'Consulta (JPY)',
        category: 'consultation',
        durationMinutes: 30,
        price: { amountCents: 5000, currency: 'JPY' },
      },
      { session: f.c.owner, tenant: f.c.tenant },
    );
    const kwd = await call<{ id: string }>(
      h,
      'procedures.create',
      {
        name: 'Consulta (KWD)',
        category: 'consultation',
        durationMinutes: 30,
        price: { amountCents: 25_000, currency: 'KWD' },
      },
      { session: f.c.owner, tenant: f.c.tenant },
    );
    await call(
      h,
      'finance.rates.create',
      { kind: 'professional', hourlyCostCents: 6001, currency: 'JPY', effectiveFrom: f.today },
      { session: f.fin, tenant: f.c.tenant },
    );
    await call(
      h,
      'finance.rates.create',
      { kind: 'room', hourlyCostCents: 12_001, currency: 'KWD', effectiveFrom: f.today },
      { session: f.fin, tenant: f.c.tenant },
    );
    const j = (
      await call<{ items: Suggestion[] }>(
        h,
        'finance.pricing.suggest',
        { procedureId: jpy.id },
        { session: f.fin, tenant: orgOnly() },
      )
    ).items[0]!;
    // 30 min of ¥6001/h = ¥3001 → /0.6 = ¥5002 (no minor unit: rounded to ¥1).
    expect(j).toMatchObject({ currency: 'JPY', costPerSessionCents: 3001, suggestedPriceCents: 5002 });
    expect(j.inputs.roundingMinor).toBe(1);
    const k = (
      await call<{ items: Suggestion[] }>(
        h,
        'finance.pricing.suggest',
        { procedureId: kwd.id },
        { session: f.fin, tenant: orgOnly() },
      )
    ).items[0]!;
    // 30 min of 12.001 KWD/h = 6.001 (6001 fils) → 10.002 → rounded to whole dinars: 10.000.
    expect(k).toMatchObject({ currency: 'KWD', costPerSessionCents: 6001, suggestedPriceCents: 10_000 });
    expect(k.inputs.roundingMinor).toBe(1000);
  });
});
