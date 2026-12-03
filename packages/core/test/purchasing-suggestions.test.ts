import type Anthropic from '@anthropic-ai/sdk';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, withContext } from '@af/db';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import {
  auditCount,
  call,
  createHarness,
  expectCode,
  makeFounder,
  stepUp,
  type Harness,
  type Session,
} from './harness';

/**
 * Smart Stock & Purchase: consumption history and the forecast of days left, the deterministic purchase
 * suggestion (FEFO, lead time, minimums, the hyaluronidase rule), the optional metered AI explanation
 * (never automatic; only proposes) and the human confirmation that creates draft orders. Also reorder
 * rules and archiving products.
 */
let h: Harness;
let c: ClinicFixture;
let manager: Session;
let pro: Session;
let rec: Session;
let fin: Session;
let toxinId: string;
let fillerId: string;
let hyalId: string;
let bioId: string;
let supplierA: string;
let supplierB: string;
let toxinLot: string;
let today: string;

type Money = { amountCents: number; currency: string };
type Line = {
  productId: string;
  supplierId: string | null;
  packages: number;
  unitPrice: Money | null;
  lineTotal: Money | null;
  reasons: string[];
  dailyUse: number;
  daysLeft: number | null;
  leadTimeDays: number;
  useFirstLot: { code: string } | null;
};
type Suggestion = {
  id: string;
  status: string;
  lines: Line[];
  totals: Money[];
  aiStatus: string;
  orderIds: string[];
  dismissReason: string | null;
  ai: {
    available: boolean;
    estimate: Money | null;
    explanation: string | null;
    proposals: { productId: string; packages: number; reason: string }[];
    cost: Money | null;
    requestedBy: { id: string } | null;
    model: string | null;
  };
};
type Forecast = {
  product: {
    dailyUse: number;
    daysLeft: number | null;
    daysLeftCapped: boolean;
    usable: number;
    status: string;
    suggestedPackages: number;
    waste: number;
  };
  windowDays: number;
  consumed: number;
  series: { date: string; used: number; discarded: number }[];
  projection: { code: string; used: number; wasted: number; expired: boolean }[];
  runsOutOn: string | null;
};

const as = (s: Session) => ({ session: s, tenant: c.tenant });
const sys = <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) =>
  withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<T>(q)).then((r) => r.rows);
const shift = (date: string, days: number) =>
  new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + days))
    .toISOString()
    .slice(0, 10);
const toolUse = (input: unknown) =>
  ({
    type: 'tool_use',
    id: 'toolu_1',
    name: 'purchase_review',
    input,
    caller: { type: 'direct' },
  }) as unknown as Anthropic.ToolUseBlock;

/** An application recorded at noon (unit time) `daysAgo` days ago; returns the movement id. */
async function applied(
  lotId: string,
  productId: string,
  quantity: number,
  daysAgo: number,
  reverses?: string,
): Promise<string> {
  const id = newId();
  await sys(sql`
    insert into stock_movements (id, organization_id, clinic_id, lot_id, product_id, kind, quantity, reverses_id, occurred_at)
    values (${id}, ${c.orgId}, ${c.clinicId}, ${lotId}, ${productId}, ${reverses ? 'reversal' : 'application'}, ${reverses ? quantity : -quantity}, ${reverses ?? null},
            ((${shift(today, -daysAgo)}::date + time '12:00') at time zone 'America/Sao_Paulo'))`);
  await sys(
    sql`update stock_lots set quantity_remaining = quantity_remaining ${reverses ? sql`+` : sql`-`} ${quantity} where id = ${lotId}`,
  );
  return id;
}

beforeAll(async () => {
  h = await createHarness('purchasing_suggest');
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder });
  manager = await c.member('unit_manager', 'manager@sg.test', 'Gerente Gil');
  pro = await c.member('professional', 'pro@sg.test', 'Dra. Paula');
  rec = await c.member('reception', 'rec@sg.test', 'Rita');
  fin = await c.member('finance', 'fin@sg.test', 'Fábio');
  const product = (kind: string, name: string, stockUnit: string, quantityPerPackage: number) =>
    call<{ id: string }>(
      h,
      'stock.products.create',
      { kind, name, stockUnit, quantityPerPackage },
      as(c.owner),
    ).then((r) => r.id);
  toxinId = await product('toxin', 'Toxina 100 U', 'U', 100);
  fillerId = await product('filler', 'Ácido hialurônico 1 ml', 'ml', 1);
  hyalId = await product('hyaluronidase', 'Hialuronidase 1500 U', 'U', 1500);
  bioId = await product('biostimulator', 'Bioestimulador', 'vial', 1);
  supplierA = (
    await call<{ id: string }>(
      h,
      'purchasing.suppliers.create',
      { name: 'Distribuidora A', leadTimeDays: 10 },
      as(c.owner),
    )
  ).id;
  supplierB = (
    await call<{ id: string }>(
      h,
      'purchasing.suppliers.create',
      { name: 'Distribuidora B', leadTimeDays: 3 },
      as(c.owner),
    )
  ).id;
  await call(
    h,
    'purchasing.suppliers.products.set',
    { supplierId: supplierA, productId: toxinId, lastPrice: { amountCents: 50_000, currency: 'BRL' } },
    as(c.owner),
  );
  await call(
    h,
    'purchasing.suppliers.products.set',
    { supplierId: supplierB, productId: hyalId, lastPrice: { amountCents: 32_000, currency: 'BRL' } },
    as(c.owner),
  );
  today = (await call<{ today: string }>(h, 'stock.overview', {}, as(c.owner))).today;
  toxinLot = (
    await call<{ id: string }>(
      h,
      'stock.lots.receive',
      { productId: toxinId, code: 'TX-1', expiresOn: shift(today, 400), packages: 4 },
      as(c.owner),
    )
  ).id;
  await call(
    h,
    'stock.lots.receive',
    { productId: fillerId, code: 'AH-1', expiresOn: shift(today, 400), packages: 5 },
    as(c.owner),
  );
  await call(
    h,
    'stock.lots.receive',
    { productId: bioId, code: 'BIO-1', expiresOn: shift(today, 20), packages: 2 },
    as(c.owner),
  );
  // 300 U applied over the last 30 days (30 U every third day), plus an application that was reversed.
  for (let d = 29; d >= 2; d -= 3) await applied(toxinLot, toxinId, 30, d);
  const wrong = await applied(toxinLot, toxinId, 50, 1);
  await applied(toxinLot, toxinId, 50, 1, wrong);
});
afterAll(() => h.close());

describe('consumption history and forecast', () => {
  it('computes the daily use from the days of history and the days of stock left (FEFO)', async () => {
    const f = await call<Forecast>(h, 'stock.products.forecast', { productId: toxinId, days: 30 }, as(pro));
    expect(f.windowDays).toBe(30);
    expect(f.consumed).toBe(300);
    expect(f.series).toHaveLength(30);
    expect(f.series[0]).toEqual({ date: shift(today, -29), used: 30, discarded: 0 });
    expect(f.series.find((d) => d.date === shift(today, -1))!.used).toBe(0);
    expect(f.product).toMatchObject({ usable: 100, dailyUse: 10, daysLeft: 10, daysLeftCapped: false });
    expect(f.runsOutOn).toBe(shift(today, 10));
    expect(f.projection).toEqual([
      expect.objectContaining({ code: 'TX-1', used: 100, wasted: 0, expired: false }),
    ]);
  });

  it('projects stock that will expire unused, and caps a product nobody uses', async () => {
    const bio = await call<Forecast>(h, 'stock.products.forecast', { productId: bioId }, as(pro));
    expect(bio.windowDays).toBe(90);
    expect(bio.product).toMatchObject({ dailyUse: 0, daysLeft: null, waste: 2 });
    expect(bio.projection[0]).toMatchObject({ code: 'BIO-1', used: 0, wasted: 2 });
    expect(bio.runsOutOn).toBeNull();
    await expectCode(call(h, 'stock.products.forecast', { productId: newId() }, as(pro)), 'not_found');
  });
});

describe('reorder rules', () => {
  it('validates minimum ≤ reorder point ≤ target and the location and supplier', async () => {
    await expectCode(
      call(
        h,
        'stock.rules.set',
        { productId: toxinId, minPackages: 3, reorderPointPackages: 2 },
        as(manager),
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'stock.rules.set',
        { productId: toxinId, minPackages: 1, reorderPointPackages: 2, targetPackages: 1 },
        as(manager),
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'stock.rules.set',
        { productId: toxinId, locationId: newId(), minPackages: 1, reorderPointPackages: 1 },
        as(manager),
      ),
      'not_found',
    );
    await expectCode(
      call(h, 'stock.rules.set', { productId: toxinId, minPackages: 1, reorderPointPackages: 1 }, as(pro)),
      'permission_denied',
    );
    const r = await call<{ id: string; minPackages: number }>(
      h,
      'stock.rules.set',
      { productId: bioId, minPackages: 1, reorderPointPackages: 1 },
      as(manager),
    );
    const again = await call<{ id: string; minPackages: number }>(
      h,
      'stock.rules.set',
      { productId: bioId, minPackages: 0, reorderPointPackages: 0 },
      as(manager),
    );
    expect(again.id).toBe(r.id);
    expect(await auditCount(h, { action: 'stock.rules.set', outcome: 'success' })).toBe(2);
    await call(h, 'stock.rules.remove', { ruleId: r.id, reason: 'Sem regra para este' }, as(manager));
    expect(
      (
        await call<{ items: unknown[] }>(
          h,
          'stock.rules.list',
          { productId: bioId, archived: true },
          as(manager),
        )
      ).items,
    ).toHaveLength(1);
  });
});

describe('purchase suggestions', () => {
  let s: Suggestion;

  it('default deny: reception and professionals cannot compute suggestions; finance reads them', async () => {
    await expectCode(call(h, 'purchasing.suggestions.generate', {}, as(rec)), 'permission_denied');
    await expectCode(call(h, 'purchasing.suggestions.generate', {}, as(pro)), 'permission_denied');
    await expectCode(call(h, 'purchasing.suggestions.generate', {}, as(fin)), 'permission_denied');
  });

  it('suggests what to buy: hyaluronidase first (safety), then by days left, with prices and totals', async () => {
    s = await call<Suggestion>(h, 'purchasing.suggestions.generate', {}, as(manager));
    expect(s.status).toBe('open');
    expect(s.lines.map((l) => l.productId)).toEqual([hyalId, toxinId]);
    const [hyal, toxin] = s.lines;
    expect(hyal).toMatchObject({
      supplierId: supplierB,
      packages: 2,
      reasons: ['out_of_stock', 'hyaluronidase_safety'],
      unitPrice: { amountCents: 32_000, currency: 'BRL' },
      lineTotal: { amountCents: 64_000, currency: 'BRL' },
    });
    // Toxin: 10 U/day, 100 U left (10 days), lead time 10 days, safety 7, review 30 → 370 U → 4 packages.
    expect(toxin).toMatchObject({
      supplierId: supplierA,
      packages: 4,
      reasons: ['forecast'],
      dailyUse: 10,
      daysLeft: 10,
      leadTimeDays: 10,
      useFirstLot: { code: 'TX-1' },
      lineTotal: { amountCents: 200_000, currency: 'BRL' },
    });
    expect(s.totals).toEqual([{ amountCents: 264_000, currency: 'BRL' }]);
    // The filler (no use, no minimum) and the biostimulator (expiring, nothing to buy) are not suggested.
    expect(s.lines.some((l) => l.productId === fillerId || l.productId === bioId)).toBe(false);
    // No AI price configured: no estimate to show.
    expect(s.ai).toMatchObject({
      available: true,
      estimate: null,
      explanation: null,
      proposals: [],
      cost: null,
    });
    const list = await call<{ items: { id: string; lineCount: number; packages: number }[] }>(
      h,
      'purchasing.suggestions.list',
      {},
      as(fin),
    );
    expect(list.items).toEqual([expect.objectContaining({ id: s.id, lineCount: 2, packages: 6 })]);
  });

  it('a minimum, a target and the on-order quantity change the suggestion', async () => {
    await call(
      h,
      'stock.rules.set',
      { productId: toxinId, minPackages: 2, reorderPointPackages: 3, targetPackages: 8 },
      as(manager),
    );
    const one = await call<Suggestion>(
      h,
      'purchasing.suggestions.generate',
      { productIds: [toxinId] },
      as(manager),
    );
    // Target 800 U, position at arrival 0 → 8 packages.
    expect(one.lines).toEqual([
      expect.objectContaining({
        productId: toxinId,
        packages: 8,
        reasons: ['below_minimum', 'reorder_point', 'forecast'],
      }),
    ]);
    const order = await call<{ id: string }>(
      h,
      'purchasing.orders.create',
      { supplierId: supplierA, lines: [{ productId: toxinId, packages: 3 }] },
      as(manager),
    );
    await call(h, 'purchasing.orders.send', { orderId: order.id }, as(manager));
    const two = await call<Suggestion>(
      h,
      'purchasing.suggestions.generate',
      { productIds: [toxinId] },
      as(manager),
    );
    // 3 packages on order: the position at arrival (300 U) is at the reorder point → 5 more up to the target.
    expect(two.lines).toEqual([
      expect.objectContaining({
        packages: 5,
        reasons: ['below_minimum', 'reorder_point', 'forecast', 'on_order'],
      }),
    ]);
    await call(h, 'purchasing.orders.cancel', { orderId: order.id, reason: 'Teste' }, as(manager));
    await call(
      h,
      'purchasing.suggestions.dismiss',
      { suggestionId: one.id, reason: 'Substituída' },
      as(manager),
    );
    await call(
      h,
      'purchasing.suggestions.dismiss',
      { suggestionId: two.id, reason: 'Substituída' },
      as(manager),
    );
    const rules = await call<{ items: { id: string }[] }>(
      h,
      'stock.rules.list',
      { productId: toxinId },
      as(manager),
    );
    await call(
      h,
      'stock.rules.remove',
      { ruleId: rules.items[0]!.id, reason: 'Voltar ao padrão' },
      as(manager),
    );
  });

  it('the AI explanation is never automatic: the cost is shown first, limits apply and it only proposes', async () => {
    await sys(
      sql`insert into usage_prices (meter_key, currency, unit_price_cents, unit_cost_cents, per_quantity) values ('ai.tokens.input', 'BRL', 300, 100, 1000), ('ai.tokens.output', 'BRL', 1500, 500, 1000)`,
    );
    const before = await call<Suggestion>(
      h,
      'purchasing.suggestions.get',
      { suggestionId: s.id },
      as(manager),
    );
    expect(before.ai.estimate?.currency).toBe('BRL');
    expect(before.ai.estimate!.amountCents).toBeGreaterThanOrEqual(3_000);
    expect(h.ai.requests).toHaveLength(0);
    await expectCode(
      call(h, 'purchasing.suggestions.explain', { suggestionId: s.id }, as(manager)),
      'validation_failed',
    );
    await expectCode(
      call(h, 'purchasing.suggestions.explain', { suggestionId: s.id, acceptCost: true }, as(fin)),
      'permission_denied',
    );
    // Spending paused by the Founder: nothing is called.
    await sys(
      sql`insert into spend_kill_switches (id, scope_type, organization_id, reason) values (af_uuidv7(), 'organization', ${c.orgId}, 'test')`,
    );
    await expectCode(
      call(h, 'purchasing.suggestions.explain', { suggestionId: s.id, acceptCost: true }, as(manager)),
      'spend_paused',
    );
    await sys(sql`update spend_kill_switches set released_at = now() where organization_id = ${c.orgId}`);
    expect(h.ai.requests).toHaveLength(0);

    h.ai.push(() => ({
      content: [
        toolUse({
          explanation:
            'A hialuronidase é obrigatória porque a unidade usa ácido hialurônico. A toxina acaba em 10 dias e o prazo do fornecedor é de 10 dias.',
          proposals: [
            { productId: toxinId, packages: 3, reason: 'O consumo caiu nas últimas semanas.' },
            { productId: hyalId, packages: 1, reason: 'Reduzir' },
            { productId: bioId, packages: 5, reason: 'Fora da sugestão' },
            { productId: toxinId, packages: 9, reason: 'Duplicada' },
          ],
        }),
      ],
      usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
    }));
    const out = await call<Suggestion>(
      h,
      'purchasing.suggestions.explain',
      { suggestionId: s.id, acceptCost: true },
      as(manager),
    );
    expect(out.aiStatus).toBe('done');
    expect(out.ai.explanation).toMatch(/obrigatória/);
    // Only products of the suggestion, once each, and never less hyaluronidase than the safety line.
    expect(out.ai.proposals).toEqual([
      {
        productId: toxinId,
        productName: 'Toxina 100 U',
        packages: 3,
        reason: 'O consumo caiu nas últimas semanas.',
      },
    ]);
    expect(out.ai.cost).toEqual({ amountCents: 600, currency: 'BRL' });
    expect(out.ai.requestedBy?.id).toBe(manager.userId);
    // The prompt carries figures, never people.
    const prompt = JSON.stringify(h.ai.requests[0]!.messages);
    expect(prompt).toContain(`productId=${toxinId}`);
    expect(prompt).not.toContain('Gerente Gil');
    const ledger = await sys<{ meter_key: string; amount_cents: string }>(
      sql`select meter_key, amount_cents from spend_ledger where organization_id = ${c.orgId} and source_id = ${s.id} order by meter_key`,
    );
    expect(ledger.map((l) => [l.meter_key, Number(l.amount_cents)])).toEqual([
      ['ai.tokens.input', 300],
      ['ai.tokens.output', 300],
    ]);
    // Nothing was ordered by the AI.
    expect(out.status).toBe('open');
    expect(out.orderIds).toEqual([]);
    h.ai.push(() => ({ content: [], stopReason: 'refusal' }));
    await expectCode(
      call(h, 'purchasing.suggestions.explain', { suggestionId: s.id, acceptCost: true }, as(manager)),
      'ai_refused',
    );
    h.ai.push(() => ({ content: [toolUse({ explanation: '' })] }));
    await expectCode(
      call(h, 'purchasing.suggestions.explain', { suggestionId: s.id, acceptCost: true }, as(manager)),
      'ai_unavailable',
    );
  });

  it('a permitted person confirms the lines (adjusted) and draft orders are created per supplier', async () => {
    await expectCode(
      call(
        h,
        'purchasing.suggestions.confirm',
        { suggestionId: s.id, lines: [{ productId: toxinId, packages: 3 }] },
        as(rec),
      ),
      'permission_denied',
    );
    await expectCode(
      call(
        h,
        'purchasing.suggestions.confirm',
        { suggestionId: s.id, lines: [{ productId: bioId, packages: 1, supplierId: supplierA }] },
        as(manager),
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'purchasing.suggestions.confirm',
        {
          suggestionId: s.id,
          lines: [
            { productId: toxinId, packages: 1 },
            { productId: toxinId, packages: 2 },
          ],
        },
        as(manager),
      ),
      'validation_failed',
    );
    const out = await call<{
      suggestion: Suggestion;
      orders: { id: string; number: number; supplierId: string; href: string }[];
    }>(
      h,
      'purchasing.suggestions.confirm',
      {
        suggestionId: s.id,
        lines: [
          { productId: hyalId, packages: 2 },
          { productId: toxinId, packages: 3 },
        ],
      },
      as(manager),
    );
    expect(out.suggestion).toMatchObject({ status: 'ordered', orderIds: out.orders.map((o) => o.id) });
    expect(out.orders.map((o) => o.supplierId)).toEqual([supplierB, supplierA]);
    expect(out.orders[0]!.href).toBe(`/estoque/pedidos/${out.orders[0]!.id}`);
    const toxinOrder = await call<{
      status: string;
      source: string;
      suggestionId: string;
      lines: { productId: string; packagesOrdered: number; unitPrice: Money | null }[];
    }>(h, 'purchasing.orders.get', { orderId: out.orders[1]!.id }, as(manager));
    expect(toxinOrder).toMatchObject({
      status: 'draft',
      source: 'suggestion',
      suggestionId: s.id,
      lines: [
        { productId: toxinId, packagesOrdered: 3, unitPrice: { amountCents: 50_000, currency: 'BRL' } },
      ],
    });
    await expectCode(
      call(
        h,
        'purchasing.suggestions.confirm',
        { suggestionId: s.id, lines: [{ productId: toxinId, packages: 3 }] },
        as(manager),
      ),
      'invalid_state',
    );
    await expectCode(
      call(h, 'purchasing.suggestions.dismiss', { suggestionId: s.id, reason: 'Tarde' }, as(manager)),
      'invalid_state',
    );
    await expectCode(
      call(h, 'purchasing.suggestions.explain', { suggestionId: s.id, acceptCost: true }, as(manager)),
      'invalid_state',
    );
    const [audit] = await sys<{ before: { status: string }; after: { status: string; orderIds: string[] } }>(
      sql`select before, after from audit_events where action = 'purchasing.suggestions.confirm' and outcome = 'success'`,
    );
    expect(audit).toMatchObject({
      before: { status: 'open' },
      after: { status: 'ordered', orderIds: out.orders.map((o) => o.id) },
    });
  });

  it('a line without any supplier must be given one', async () => {
    const bioRule = await call<{ id: string }>(
      h,
      'stock.rules.set',
      { productId: bioId, minPackages: 5, reorderPointPackages: 5 },
      as(manager),
    );
    const sg = await call<Suggestion>(
      h,
      'purchasing.suggestions.generate',
      { productIds: [bioId] },
      as(manager),
    );
    expect(sg.lines).toEqual([
      expect.objectContaining({ productId: bioId, supplierId: null, unitPrice: null }),
    ]);
    expect(sg.totals).toEqual([]);
    const err = await expectCode(
      call(
        h,
        'purchasing.suggestions.confirm',
        { suggestionId: sg.id, lines: [{ productId: bioId, packages: 3 }] },
        as(manager),
      ),
      'validation_failed',
    );
    expect(err.details).toMatchObject({ fields: { 'lines.0.supplierId': 'required' } });
    const out = await call<{ orders: { supplierId: string }[] }>(
      h,
      'purchasing.suggestions.confirm',
      { suggestionId: sg.id, lines: [{ productId: bioId, packages: 3, supplierId: supplierB }] },
      as(manager),
    );
    expect(out.orders.map((o) => o.supplierId)).toEqual([supplierB]);
    await call(h, 'stock.rules.remove', { ruleId: bioRule.id, reason: 'Fim do teste' }, as(manager));
  });
});

describe('archiving products', () => {
  it('is sensitive, refused while there is stock or an open order, and restorable', async () => {
    await expectCode(
      call(h, 'stock.products.archive', { productId: fillerId, reason: 'Descontinuado' }, as(manager)),
      'permission_denied',
    );
    await stepUp(h, c.owner);
    await expectCode(
      call(h, 'stock.products.archive', { productId: fillerId, reason: 'Descontinuado' }, as(c.owner)),
      'invalid_state',
    );
    const other = await call<{ id: string }>(
      h,
      'stock.products.create',
      { kind: 'other', name: 'Cânula 25G', stockUnit: 'vial', quantityPerPackage: 1 },
      as(c.owner),
    );
    await call(h, 'stock.products.archive', { productId: other.id, reason: 'Não usamos mais' }, as(c.owner));
    const archived = await call<{ items: { id: string }[] }>(h, 'stock.products.archived', {}, as(c.owner));
    expect(archived.items.map((p) => p.id)).toEqual([other.id]);
    // The product itself stays readable (with the reason) so it can be restored from its sheet.
    expect(await call(h, 'stock.products.get', { productId: other.id }, as(manager))).toMatchObject({
      id: other.id,
      archived: true,
      archivedReason: 'Não usamos mais',
      active: false,
    });
    const overview = await call<{ items: { id: string }[] }>(h, 'stock.overview', {}, as(c.owner));
    expect(overview.items.some((p) => p.id === other.id)).toBe(false);
    await call(h, 'stock.products.restore', { productId: other.id }, as(c.owner));
    expect(
      (await call<{ items: unknown[] }>(h, 'stock.products.archived', {}, as(c.owner))).items,
    ).toHaveLength(0);
    expect(await call(h, 'stock.products.get', { productId: other.id }, as(c.owner))).toMatchObject({
      archived: false,
      archivedReason: null,
      active: true,
    });
    const [row] = await sys<{ deleted_at: string | null; deletion_reason: string | null }>(
      sql`select deleted_at, deletion_reason from products where id = ${other.id}`,
    );
    expect(row!.deleted_at).toBeNull();
    expect(await auditCount(h, { action: 'stock.products.archive', outcome: 'success' })).toBe(1);
    expect(await auditCount(h, { action: 'stock.products.restore', outcome: 'success' })).toBe(1);
  });
});
