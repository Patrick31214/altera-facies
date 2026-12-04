import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import {
  auditCount,
  call,
  createHarness,
  expectCode,
  makeFounder,
  type Harness,
  type Session,
} from './harness';

/** Smart Stock & Purchase: suppliers and purchase orders (draft → sent → received → closed), receiving into lots. */
let h: Harness;
let c: ClinicFixture;
let other: ClinicFixture;
let manager: Session;
let pro: Session;
let rec: Session;
let fin: Session;
let fillerId: string;
let hyalId: string;
let supplierId: string;

type Money = { amountCents: number; currency: string };
type Supplier = {
  id: string;
  name: string;
  currency: string;
  leadTimeDays: number;
  phone: string | null;
  archived: boolean;
  productCount: number;
};
type SupplierDetail = Supplier & {
  products: { productId: string; lastPrice: Money | null; preferred: boolean; leadTimeDays: number | null }[];
};
type Line = {
  id: string;
  productId: string;
  packagesOrdered: number;
  packagesReceived: number;
  packagesPending: number;
  unitPrice: Money | null;
  lineTotal: Money | null;
};
type Order = {
  id: string;
  number: number;
  status: string;
  total: Money;
  hasUnpricedLines: boolean;
  expectedOn: string | null;
  overdue: boolean;
  archived: boolean;
  cancelReason: string | null;
  closeReason: string | null;
  lines: Line[];
  receipts: {
    id: string;
    invoiceNumber: string | null;
    invoiceTotal: Money | null;
    lines: { lotId: string; lotCode: string; packages: number; quantity: number; unitPrice: Money | null }[];
  }[];
};

/** A date `offset` days from the harness clock, in the clinic's time zone (stock dates are local days). */
const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(h.services.now().getTime() + offset * 86_400_000));
const as = (s: Session) => ({ session: s, tenant: c.tenant });
const sys = <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) =>
  withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<T>(q)).then((r) => r.rows);
const rejectsWith = async (p: Promise<unknown>, re: RegExp) => {
  try {
    await p;
  } catch (error) {
    const e = error as Error & { cause?: Error };
    expect(`${e.message} ${e.cause?.message ?? ''}`).toMatch(re);
    return;
  }
  throw new Error('expected a database error');
};

beforeAll(async () => {
  h = await createHarness('purchasing_orders');
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder });
  other = await clinicFixture(h, { founder });
  manager = await c.member('unit_manager', 'manager@po.test', 'Gerente Gil');
  pro = await c.member('professional', 'pro@po.test', 'Dra. Paula');
  rec = await c.member('reception', 'rec@po.test', 'Rita');
  fin = await c.member('finance', 'fin@po.test', 'Fábio Financeiro');
  fillerId = (
    await call<{ id: string }>(
      h,
      'stock.products.create',
      { kind: 'filler', name: 'Ácido hialurônico 1 ml', stockUnit: 'ml', quantityPerPackage: 1 },
      as(c.owner),
    )
  ).id;
  hyalId = (
    await call<{ id: string }>(
      h,
      'stock.products.create',
      { kind: 'hyaluronidase', name: 'Hialuronidase 1500 U', stockUnit: 'U', quantityPerPackage: 1500 },
      as(c.owner),
    )
  ).id;
});
afterAll(() => h.close());

describe('suppliers', () => {
  it('creates a supplier in the organization currency with a normalized phone', async () => {
    const s = await call<Supplier>(
      h,
      'purchasing.suppliers.create',
      { name: 'Distribuidora Sul', phone: '(11) 98765-4321', leadTimeDays: 5, taxId: '12.345.678/0001-90' },
      as(c.owner),
    );
    expect(s).toMatchObject({
      name: 'Distribuidora Sul',
      currency: 'BRL',
      leadTimeDays: 5,
      phone: '+5511987654321',
      archived: false,
    });
    supplierId = s.id;
    await expectCode(
      call(h, 'purchasing.suppliers.create', { name: 'distribuidora sul' }, as(c.owner)),
      'already_exists',
    );
    await expectCode(
      call(h, 'purchasing.suppliers.create', { name: 'Telefone ruim', phone: '123' }, as(c.owner)),
      'validation_failed',
    );
  });

  it('default deny: only those who manage suppliers create or change them', async () => {
    await expectCode(
      call(h, 'purchasing.suppliers.create', { name: 'Outro' }, as(manager)),
      'permission_denied',
    );
    await expectCode(call(h, 'purchasing.suppliers.list', {}, as(pro)), 'permission_denied');
    const list = await call<{ items: Supplier[] }>(h, 'purchasing.suppliers.list', {}, as(rec));
    expect(list.items.map((s) => s.name)).toEqual(['Distribuidora Sul']);
    // Finance manages suppliers across the organization.
    const s = await call<Supplier>(
      h,
      'purchasing.suppliers.update',
      { supplierId, notes: 'Entrega às terças', leadTimeDays: 6 },
      as(fin),
    );
    expect(s.leadTimeDays).toBe(6);
    // Another organization never sees it.
    await expectCode(
      call(h, 'purchasing.suppliers.get', { supplierId }, { session: other.owner, tenant: other.tenant }),
      'not_found',
    );
  });

  it('records the products a supplier provides, with the last price and one preferred supplier per product', async () => {
    await call(
      h,
      'purchasing.suppliers.products.set',
      {
        supplierId,
        productId: fillerId,
        lastPrice: { amountCents: 45_000, currency: 'BRL' },
        preferred: true,
        leadTimeDays: 3,
      },
      as(c.owner),
    );
    await call(
      h,
      'purchasing.suppliers.products.set',
      { supplierId, productId: hyalId, lastPrice: { amountCents: 32_000, currency: 'BRL' } },
      as(c.owner),
    );
    const second = await call<Supplier>(
      h,
      'purchasing.suppliers.create',
      { name: 'Atacado Norte', leadTimeDays: 10 },
      as(c.owner),
    );
    await call(
      h,
      'purchasing.suppliers.products.set',
      {
        supplierId: second.id,
        productId: fillerId,
        lastPrice: { amountCents: 43_000, currency: 'BRL' },
        preferred: true,
      },
      as(c.owner),
    );
    const first = await call<SupplierDetail>(h, 'purchasing.suppliers.get', { supplierId }, as(c.owner));
    expect(first.products.find((p) => p.productId === fillerId)).toMatchObject({
      lastPrice: { amountCents: 45_000, currency: 'BRL' },
      preferred: false,
      leadTimeDays: 3,
    });
    expect(first.productCount).toBe(2);
    await expectCode(
      call(
        h,
        'purchasing.suppliers.products.set',
        { supplierId, productId: fillerId, lastPrice: { amountCents: 1, currency: 'USD' } },
        as(c.owner),
      ),
      'currency_mismatch',
    );
    const filtered = await call<{ items: Supplier[] }>(
      h,
      'purchasing.suppliers.list',
      { productId: hyalId },
      as(c.owner),
    );
    expect(filtered.items.map((s) => s.id)).toEqual([supplierId]);
    // Filtered by a product, each supplier carries its offer for it (price in its currency, lead time).
    const offers = await call<{
      items: (Supplier & {
        offer: { lastPrice: Money | null; leadTimeDays: number | null; preferred: boolean } | null;
      })[];
    }>(h, 'purchasing.suppliers.list', { productId: fillerId }, as(c.owner));
    expect(Object.fromEntries(offers.items.map((s) => [s.id, s.offer]))).toEqual({
      [supplierId]: {
        lastPrice: { amountCents: 45_000, currency: 'BRL' },
        lastPricedAt: expect.any(String),
        leadTimeDays: 3,
        preferred: false,
      },
      [second.id]: {
        lastPrice: { amountCents: 43_000, currency: 'BRL' },
        lastPricedAt: expect.any(String),
        leadTimeDays: null,
        preferred: true,
      },
    });
    expect(
      (
        await call<{ items: { offer: unknown }[] }>(h, 'purchasing.suppliers.list', {}, as(c.owner))
      ).items.every((s) => s.offer === null),
    ).toBe(true);
    // Removing a product is a soft delete with a reason.
    await call(
      h,
      'purchasing.suppliers.products.remove',
      { supplierId: second.id, productId: fillerId, reason: 'Parou de fornecer' },
      as(c.owner),
    );
    const rows = await sys<{ deletion_reason: string }>(
      sql`select deletion_reason from supplier_products where supplier_id = ${second.id}`,
    );
    expect(rows).toEqual([{ deletion_reason: 'Parou de fornecer' }]);
  });
});

describe('purchase orders', () => {
  let order: Order;

  it('creates a draft priced from the supplier’s last price', async () => {
    order = await call<Order>(
      h,
      'purchasing.orders.create',
      {
        supplierId,
        lines: [
          { productId: fillerId, packages: 10 },
          { productId: hyalId, packages: 2, unitPrice: { amountCents: 30_000, currency: 'BRL' } },
        ],
      },
      as(manager),
    );
    expect(order.status).toBe('draft');
    expect(order.number).toBe(1);
    expect(
      order.lines.map((l) => [l.packagesOrdered, l.unitPrice?.amountCents, l.lineTotal?.amountCents]),
    ).toEqual([
      [10, 45_000, 450_000],
      [2, 30_000, 60_000],
    ]);
    expect(order.total).toEqual({ amountCents: 510_000, currency: 'BRL' });
    await expectCode(
      call(
        h,
        'purchasing.orders.create',
        {
          supplierId,
          lines: [
            { productId: fillerId, packages: 1 },
            { productId: fillerId, packages: 2 },
          ],
        },
        as(manager),
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'purchasing.orders.create',
        {
          supplierId,
          lines: [{ productId: fillerId, packages: 1, unitPrice: { amountCents: 1, currency: 'USD' } }],
        },
        as(manager),
      ),
      'currency_mismatch',
    );
    await expectCode(
      call(h, 'purchasing.orders.create', { supplierId, lines: [] }, as(rec)),
      'permission_denied',
    );
  });

  it('edits only drafts, then sends with the expected date from the lead time', async () => {
    order = await call<Order>(
      h,
      'purchasing.orders.update',
      {
        orderId: order.id,
        lines: [
          { productId: fillerId, packages: 10 },
          { productId: hyalId, packages: 3 },
        ],
      },
      as(manager),
    );
    expect(order.lines.map((l) => [l.packagesOrdered, l.unitPrice?.amountCents])).toEqual([
      [10, 45_000],
      [3, 32_000],
    ]);
    const empty = await call<Order>(h, 'purchasing.orders.create', { supplierId }, as(manager));
    await expectCode(
      call(h, 'purchasing.orders.send', { orderId: empty.id }, as(manager)),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'purchasing.orders.receive',
        {
          orderId: order.id,
          lines: [{ lineId: order.lines[0]!.id, code: 'X', expiresOn: day(300), packages: 1 }],
        },
        as(manager),
      ),
      'invalid_state',
    );
    order = await call<Order>(h, 'purchasing.orders.send', { orderId: order.id }, as(manager));
    expect(order).toMatchObject({ status: 'sent', expectedOn: day(6), overdue: false });
    await expectCode(
      call(h, 'purchasing.orders.update', { orderId: order.id, notes: 'x' }, as(manager)),
      'invalid_state',
    );
    // A draft can be archived (soft delete) and restored; a sent order cannot be archived.
    await call(
      h,
      'purchasing.orders.archive',
      { orderId: empty.id, reason: 'Criado por engano' },
      as(manager),
    );
    const archived = await call<{ items: Order[] }>(
      h,
      'purchasing.orders.list',
      { archived: true },
      as(manager),
    );
    expect(archived.items.map((o) => o.id)).toEqual([empty.id]);
    await call(h, 'purchasing.orders.restore', { orderId: empty.id }, as(manager));
    await expectCode(
      call(h, 'purchasing.orders.archive', { orderId: order.id, reason: 'Não pode' }, as(manager)),
      'invalid_state',
    );
    await call(h, 'purchasing.orders.cancel', { orderId: empty.id, reason: 'Não precisa mais' }, as(manager));
  });

  it('receives part of the order: lots, movements, invoice and the supplier’s last price', async () => {
    const [filler, hyal] = order.lines;
    await expectCode(
      call(
        h,
        'purchasing.orders.receive',
        {
          orderId: order.id,
          lines: [{ lineId: filler!.id, code: 'AH-1', expiresOn: day(300), packages: 11 }],
        },
        as(rec),
      ),
      'validation_failed',
    );
    await expectCode(
      call(
        h,
        'purchasing.orders.receive',
        { orderId: order.id, lines: [{ lineId: filler!.id, code: 'AH-1', expiresOn: day(-1), packages: 1 }] },
        as(rec),
      ),
      'lot_expired',
    );
    await expectCode(
      call(
        h,
        'purchasing.orders.receive',
        {
          orderId: order.id,
          invoice: { total: { amountCents: 1, currency: 'USD' } },
          lines: [{ lineId: filler!.id, code: 'AH-1', expiresOn: day(300), packages: 1 }],
        },
        as(rec),
      ),
      'currency_mismatch',
    );
    // One line arriving as two lots (different expiry), at the invoice price.
    order = await call<Order>(
      h,
      'purchasing.orders.receive',
      {
        orderId: order.id,
        invoice: { number: '000123', date: day(0), total: { amountCents: 270_000, currency: 'BRL' } },
        lines: [
          {
            lineId: filler!.id,
            code: 'AH-1',
            expiresOn: day(200),
            packages: 4,
            unitPrice: { amountCents: 44_000, currency: 'BRL' },
          },
          {
            lineId: filler!.id,
            code: 'AH-2',
            expiresOn: day(400),
            packages: 2,
            unitPrice: { amountCents: 44_000, currency: 'BRL' },
          },
        ],
      },
      as(rec),
    );
    expect(order.status).toBe('partially_received');
    expect(order.lines.map((l) => [l.packagesReceived, l.packagesPending])).toEqual([
      [6, 4],
      [0, 3],
    ]);
    expect(order.receipts).toHaveLength(1);
    expect(order.receipts[0]).toMatchObject({
      invoiceNumber: '000123',
      invoiceTotal: { amountCents: 270_000, currency: 'BRL' },
    });
    expect(
      order.receipts[0]!.lines.map((l) => [l.lotCode, l.packages, l.quantity, l.unitPrice?.amountCents]),
    ).toEqual([
      ['AH-1', 4, 4, 44_000],
      ['AH-2', 2, 2, 44_000],
    ]);
    const lots = await sys<{
      code: string;
      supplier_id: string;
      purchase_order_id: string;
      quantity_remaining: string;
      unit_cost_cents: string;
    }>(
      sql`select code, supplier_id, purchase_order_id, quantity_remaining, unit_cost_cents from stock_lots where purchase_order_id = ${order.id} order by code`,
    );
    expect(
      lots.map((l) => [l.code, l.supplier_id, Number(l.quantity_remaining), Number(l.unit_cost_cents)]),
    ).toEqual([
      ['AH-1', supplierId, 4, 44_000],
      ['AH-2', supplierId, 2, 44_000],
    ]);
    // Lots are found by the start of their printed code (case, spaces and dashes ignored).
    const found = await call<{ items: { code: string }[] }>(
      h,
      'stock.lots.search',
      { code: 'ah 2' },
      as(manager),
    );
    expect(found.items.map((l) => l.code)).toEqual(['AH-2']);
    const both = await call<{ items: { code: string }[] }>(
      h,
      'stock.lots.search',
      { code: 'ah-' },
      as(manager),
    );
    expect(both.items.map((l) => l.code)).toEqual(['AH-1', 'AH-2']);
    const moves = await sys<{ kind: string; quantity: string; source_type: string; source_id: string }>(
      sql`select kind, quantity, source_type, source_id from stock_movements where source_id = ${order.id} order by quantity`,
    );
    expect(moves.map((m) => [m.kind, Number(m.quantity), m.source_type])).toEqual([
      ['receipt', 2, 'purchase_order'],
      ['receipt', 4, 'purchase_order'],
    ]);
    const supplier = await call<SupplierDetail>(h, 'purchasing.suppliers.get', { supplierId }, as(c.owner));
    expect(supplier.products.find((p) => p.productId === fillerId)?.lastPrice).toEqual({
      amountCents: 44_000,
      currency: 'BRL',
    });
    // Every receipt also asked the stock watch to re-check the unit.
    expect(h.jobs.take('purchasing.stock_check').length).toBeGreaterThan(0);
    // The same code adds to the existing lot on a later receipt.
    order = await call<Order>(
      h,
      'purchasing.orders.receive',
      { orderId: order.id, lines: [{ lineId: filler!.id, code: 'AH-1', expiresOn: day(200), packages: 1 }] },
      as(rec),
    );
    expect(order.receipts).toHaveLength(2);
    const ah1 = await sys<{ quantity_remaining: string }>(
      sql`select quantity_remaining from stock_lots where code = 'AH-1' and purchase_order_id = ${order.id}`,
    );
    expect(Number(ah1[0]!.quantity_remaining)).toBe(5);
    void hyal;
  });

  it('keeps receipts append-only', async () => {
    await rejectsWith(
      withContext(h.services.db, { scope: 'system' }, (tx) =>
        tx.execute(sql`update purchase_receipts set invoice_number = 'x' where order_id = ${order.id}`),
      ),
      /append-only|permission denied/i,
    );
    await rejectsWith(
      withContext(h.services.db, { scope: 'system' }, (tx) =>
        tx.execute(sql`delete from purchase_receipt_lines`),
      ),
      /append-only|permission denied/i,
    );
  });

  it('finance reads orders but cannot receive goods; professionals cannot read them', async () => {
    const list = await call<{ items: Order[] }>(h, 'purchasing.orders.list', { status: 'open' }, as(fin));
    expect(list.items.map((o) => o.id)).toEqual([order.id]);
    await expectCode(
      call(
        h,
        'purchasing.orders.receive',
        {
          orderId: order.id,
          lines: [{ lineId: order.lines[1]!.id, code: 'HY-1', expiresOn: day(300), packages: 1 }],
        },
        as(fin),
      ),
      'permission_denied',
    );
    await expectCode(call(h, 'purchasing.orders.list', {}, as(pro)), 'permission_denied');
    await expectCode(
      call(h, 'purchasing.orders.get', { orderId: order.id }, { session: other.owner, tenant: other.tenant }),
      'not_found',
    );
  });

  it('closing a partly received order needs a reason; a received order closes without one', async () => {
    await expectCode(
      call(h, 'purchasing.orders.close', { orderId: order.id }, as(manager)),
      'validation_failed',
    );
    await expectCode(
      call(h, 'purchasing.orders.cancel', { orderId: order.id, reason: 'Tarde demais' }, as(manager)),
      'invalid_state',
    );
    const closed = await call<Order>(
      h,
      'purchasing.orders.close',
      { orderId: order.id, reason: 'Fornecedor sem hialuronidase' },
      as(manager),
    );
    expect(closed).toMatchObject({ status: 'closed', closeReason: 'Fornecedor sem hialuronidase' });
    await expectCode(
      call(
        h,
        'purchasing.orders.receive',
        {
          orderId: order.id,
          lines: [{ lineId: order.lines[1]!.id, code: 'HY-1', expiresOn: day(300), packages: 1 }],
        },
        as(rec),
      ),
      'invalid_state',
    );

    const full = await call<Order>(
      h,
      'purchasing.orders.create',
      { supplierId, lines: [{ productId: hyalId, packages: 1 }] },
      as(manager),
    );
    await call(h, 'purchasing.orders.send', { orderId: full.id, expectedOn: day(2) }, as(manager));
    const got = await call<Order>(
      h,
      'purchasing.orders.receive',
      {
        orderId: full.id,
        lines: [
          {
            lineId: full.lines[0]!.id,
            code: 'HY-1',
            expiresOn: day(500),
            packages: 1,
            unitPrice: { amountCents: 30_750, currency: 'BRL' },
          },
        ],
      },
      as(rec),
    );
    expect(got.status).toBe('received');
    // The receipt keeps the package price; the lot stores the cost of one stock unit:
    // R$ 307,50 for 1500 U = 20.5 cents per U, rounded half up to 21.
    expect(got.receipts[0]!.lines[0]!.unitPrice).toEqual({ amountCents: 30_750, currency: 'BRL' });
    const [hyLot] = await sys<{ unit_cost_cents: string; currency: string }>(
      sql`select unit_cost_cents, currency from stock_lots where purchase_order_id = ${full.id}`,
    );
    expect([Number(hyLot!.unit_cost_cents), hyLot!.currency]).toEqual([21, 'BRL']);
    expect((await call<Order>(h, 'purchasing.orders.close', { orderId: full.id }, as(manager))).status).toBe(
      'closed',
    );
  });

  it('a sent order past its expected date is overdue', async () => {
    const late = await call<Order>(
      h,
      'purchasing.orders.create',
      { supplierId, lines: [{ productId: fillerId, packages: 1 }] },
      as(manager),
    );
    await call(h, 'purchasing.orders.send', { orderId: late.id, expectedOn: day(1) }, as(manager));
    // The supplier promised it for two days ago.
    await sys(sql`update purchase_orders set expected_on = ${day(-2)}::date where id = ${late.id}`);
    const overdue = await call<{ items: Order[] }>(
      h,
      'purchasing.orders.list',
      { status: 'overdue' },
      as(manager),
    );
    expect(overdue.items.map((o) => [o.id, o.overdue])).toEqual([[late.id, true]]);
    const cancelled = await call<Order>(
      h,
      'purchasing.orders.cancel',
      { orderId: late.id, reason: 'Fornecedor não entregou' },
      as(manager),
    );
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Fornecedor não entregou' });
  });

  it('a supplier with open orders cannot be archived; archived suppliers can be restored', async () => {
    const open = await call<Order>(
      h,
      'purchasing.orders.create',
      { supplierId, lines: [{ productId: fillerId, packages: 1 }] },
      as(manager),
    );
    await expectCode(
      call(h, 'purchasing.suppliers.archive', { supplierId, reason: 'Encerrado' }, as(c.owner)),
      'invalid_state',
    );
    await call(h, 'purchasing.orders.cancel', { orderId: open.id, reason: 'Sem uso' }, as(manager));
    await call(h, 'purchasing.suppliers.archive', { supplierId, reason: 'Contrato encerrado' }, as(c.owner));
    await expectCode(
      call(h, 'purchasing.orders.create', { supplierId, lines: [] }, as(manager)),
      'not_found',
    );
    const archived = await call<{ items: Supplier[] }>(
      h,
      'purchasing.suppliers.list',
      { archived: true },
      as(c.owner),
    );
    expect(archived.items.map((s) => s.id)).toEqual([supplierId]);
    await call(h, 'purchasing.suppliers.restore', { supplierId }, as(c.owner));
    expect((await call<Supplier>(h, 'purchasing.suppliers.get', { supplierId }, as(c.owner))).archived).toBe(
      false,
    );
    const rows = await sys<{ deleted_at: string | null }>(
      sql`select deleted_at from suppliers where id = ${supplierId}`,
    );
    expect(rows[0]!.deleted_at).toBeNull();
  });

  it('audits every change with before and after', async () => {
    expect(await auditCount(h, { action: 'purchasing.orders.receive', outcome: 'success' })).toBe(3);
    expect(await auditCount(h, { action: 'purchasing.orders.receive', outcome: 'denied' })).toBe(1);
    expect(await auditCount(h, { action: 'purchasing.orders.send', outcome: 'success' })).toBe(3);
    expect(await auditCount(h, { action: 'purchasing.suppliers.archive', outcome: 'success' })).toBe(1);
    // Each lot received through an order is audited by the shared receive logic.
    expect(await auditCount(h, { action: 'stock.lots.receive', outcome: 'success' })).toBe(4);
    const [row] = await sys<{ before: { status: string }; after: { status: string } }>(
      sql`select before, after from audit_events where action = 'purchasing.orders.close' order by occurred_at limit 1`,
    );
    expect(row).toMatchObject({ before: { status: 'partially_received' }, after: { status: 'closed' } });
    const denied = await sys<{ n: number }>(
      sql`select count(*)::int as n from audit_events where action = 'purchasing.orders.list' and outcome = 'denied'`,
    );
    expect(denied[0]!.n).toBeGreaterThan(0);
  });
});
