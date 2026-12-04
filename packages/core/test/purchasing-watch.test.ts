import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { checkClinicStock, escalateStockAlerts, sweepStockClinics } from '../src/index';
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

/**
 * Smart Stock & Purchase: the stock watch (expiry 90/60/30, expired lots blocked, minimums) and the hard
 * safety rule (hyaluronidase above its minimum wherever hyaluronic acid is stocked), with escalation.
 */
let h: Harness;
let c: ClinicFixture;
let manager: Session;
let pro: Session;
let rec: Session;
let fillerId: string;
let hyalId: string;
let toxinId: string;

type Alert = {
  id: string;
  kind: string;
  severity: string;
  status: string;
  dedupeKey?: string;
  lotId: string | null;
  productId: string | null;
  thresholdDays: number | null;
  escalationLevel: number;
  nextEscalationAt: string | null;
  acknowledgedBy: { id: string; name: string } | null;
  resolution: string | null;
  href: string;
  data: Record<string, unknown>;
};
type Card = {
  state: string;
  required: boolean;
  guardian: { id: string; name: string } | null;
  alert: { id: string; status: string; escalationLevel: number; acknowledgedByName: string | null } | null;
  products: { productId: string; usablePackages: number; minPackages: number; ok: boolean }[];
  href: string;
};
type Overview = {
  hyaluronidase: Card;
  counts: Record<string, number>;
  items: {
    id: string;
    status: string;
    usable: number;
    expired: number;
    expiring: { d30: number; d60: number; d90: number };
    useFirst: { code: string } | null;
    byLocation: { locationId: string | null; belowMinimum: boolean }[];
  }[];
};

/** A date `offset` days from the harness clock, in the clinic's time zone (stock dates are local days). */
const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(h.services.now().getTime() + offset * 86_400_000));
const as = (s: Session) => ({ session: s, tenant: c.tenant });
const sys = <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) =>
  withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<T>(q)).then((r) => r.rows);
const check = () => checkClinicStock(h.services, c.orgId, c.clinicId);
const notes = (category: string) =>
  sys<{ user_id: string; source_id: string; link: string; priority: string; title: string }>(
    sql`select user_id, source_id, link, priority, title from notifications where category = ${category} order by created_at, user_id`,
  );
const alerts = (q: Record<string, unknown> = {}) =>
  call<{ items: Alert[] }>(h, 'stock.alerts.list', q, as(c.owner)).then((r) => r.items);
const receive = (
  productId: string,
  code: string,
  expiresOn: string,
  packages: number,
  extra: Record<string, unknown> = {},
) =>
  call<{ id: string }>(
    h,
    'stock.lots.receive',
    { productId, code, expiresOn, packages, ...extra },
    as(c.owner),
  ).then((r) => r.id);

beforeAll(async () => {
  h = await createHarness('purchasing_watch');
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder, clinics: ['Centro', 'Sul'] });
  manager = await c.member('unit_manager', 'manager@watch.test', 'Gerente Gil');
  pro = await c.member('professional', 'pro@watch.test', 'Dra. Paula');
  rec = await c.member('reception', 'rec@watch.test', 'Rita');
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
  toxinId = (
    await call<{ id: string }>(
      h,
      'stock.products.create',
      { kind: 'toxin', name: 'Toxina 100 U', stockUnit: 'U', quantityPerPackage: 100, minStockPackages: 2 },
      as(c.owner),
    )
  ).id;
});
afterAll(() => h.close());

describe('the hyaluronidase safety rule', () => {
  let alertId: string;

  it('does not apply while the unit stocks no hyaluronic acid', async () => {
    const out = await check();
    expect(out.opened.hyaluronidase).toBe(0);
    const o = await call<Overview>(h, 'stock.overview', {}, as(c.owner));
    expect(o.hyaluronidase).toMatchObject({
      state: 'not_required',
      required: false,
      alert: null,
      href: '/estoque?secao=hialuronidase',
    });
  });

  it('opens an urgent alert as soon as a filler is stocked without hyaluronidase, telling everyone who manages alerts (no named person yet)', async () => {
    await receive(fillerId, 'AH-1', day(400), 5);
    expect(h.jobs.take('purchasing.stock_check')).toHaveLength(1);
    const out = await check();
    expect(out.opened.hyaluronidase).toBe(1);
    const [a] = await alerts({ kind: 'hyaluronidase_low' });
    expect(a).toMatchObject({
      severity: 'urgent',
      status: 'open',
      escalationLevel: 0,
      href: '/estoque?secao=hialuronidase',
      data: { state: 'missing', usablePackages: 0, minPackages: 1 },
    });
    alertId = a!.id;
    const sent = await notes('stock.hyaluronidase_low');
    expect(new Set(sent.map((n) => n.user_id))).toEqual(new Set([c.owner.userId, manager.userId]));
    expect(
      sent.every(
        (n) =>
          n.source_id === `${alertId}:0` &&
          n.priority === 'urgent' &&
          n.link === '/estoque?secao=hialuronidase',
      ),
    ).toBe(true);
    // Re-running the check never repeats it.
    expect(await check()).toMatchObject({ opened: { hyaluronidase: 0 }, notified: 0 });
    expect(await notes('stock.hyaluronidase_low')).toHaveLength(2);
  });

  it('shows on the stock overview and on the Daily Briefing', async () => {
    const o = await call<Overview>(h, 'stock.overview', {}, as(pro));
    expect(o.hyaluronidase).toMatchObject({
      state: 'missing',
      required: true,
      alert: { id: alertId, status: 'open', escalationLevel: 0 },
    });
    const b = await call<{
      items: {
        source: string;
        kind: string;
        severity: string;
        href: string;
        params: Record<string, unknown>;
      }[];
    }>(h, 'briefing.daily', { clinicId: c.clinicId }, as(c.owner));
    const item = b.items.find((i) => i.source === 'stock' && i.kind.startsWith('stock.hyaluronidase'));
    expect(item).toMatchObject({
      kind: 'stock.hyaluronidase_missing',
      severity: 'urgent',
      href: '/estoque?secao=hialuronidase',
      params: { packages: 0, min: 1 },
    });
    expect(b.items[0]!.severity).toBe('urgent');
  });

  it('escalates every interval until someone acknowledges, then stops', async () => {
    expect(await escalateStockAlerts(h.services)).toEqual({ notified: 0 });
    await sys(
      sql`update stock_alerts set next_escalation_at = now() - interval '1 minute' where id = ${alertId}`,
    );
    const out = await escalateStockAlerts(h.services);
    expect(out.notified).toBe(2);
    expect(
      (await notes('stock.hyaluronidase_low')).filter((n) => n.source_id === `${alertId}:1`),
    ).toHaveLength(2);
    expect((await notes('stock.hyaluronidase_low')).at(-1)!.title).toMatch(/^Sem resposta há \d+ min/);
    const [a] = await alerts({ kind: 'hyaluronidase_low' });
    expect(a!.escalationLevel).toBe(1);
    expect(new Date(a!.nextEscalationAt!).getTime()).toBeGreaterThan(
      h.services.now().getTime() + 59 * 60_000,
    );
    // Acknowledging is for those who manage alerts.
    await expectCode(call(h, 'stock.alerts.acknowledge', { alertId }, as(pro)), 'permission_denied');
    const ack = await call<Alert>(
      h,
      'stock.alerts.acknowledge',
      { alertId, note: 'Pedido feito ao fornecedor' },
      as(manager),
    );
    expect(ack).toMatchObject({
      status: 'acknowledged',
      nextEscalationAt: null,
      acknowledgedBy: { id: manager.userId, name: 'Gerente Gil' },
    });
    await expectCode(call(h, 'stock.alerts.acknowledge', { alertId }, as(manager)), 'invalid_state');
    await sys(
      sql`update stock_alerts set next_escalation_at = now() - interval '1 minute' where id = ${alertId}`,
    );
    expect(await escalateStockAlerts(h.services)).toEqual({ notified: 0 });
    // It stays visible until the stock is restored.
    const o = await call<Overview>(h, 'stock.overview', {}, as(c.owner));
    expect(o.hyaluronidase.alert).toMatchObject({
      status: 'acknowledged',
      acknowledgedByName: 'Gerente Gil',
    });
    expect(await auditCount(h, { action: 'stock.alerts.acknowledge', outcome: 'success' })).toBe(1);
  });

  it('resolves by itself when hyaluronidase is restocked', async () => {
    const lot = await receive(hyalId, 'HY-1', day(500), 1);
    await check();
    const [a] = await alerts({ kind: 'hyaluronidase_low', status: 'resolved' });
    expect(a).toMatchObject({ id: alertId, resolution: 'stock_restored' });
    expect(await alerts({ kind: 'hyaluronidase_low' })).toHaveLength(0);
    const o = await call<Overview>(h, 'stock.overview', {}, as(c.owner));
    expect(o.hyaluronidase).toMatchObject({
      state: 'ok',
      alert: null,
      products: [{ productId: hyalId, usablePackages: 1, minPackages: 1, ok: true }],
    });
    expect(o.items.find((i) => i.id === hyalId)?.useFirst?.code).toBe('HY-1');
    void lot;
  });

  it('with a named responsible person, alerts them first and everyone else on escalation', async () => {
    await expectCode(
      call(h, 'stock.settings.update', { hyaluronidaseGuardianId: pro.userId }, as(c.owner)),
      'validation_failed',
    );
    await expectCode(
      call(h, 'stock.settings.update', { hyaluronidaseGuardianId: manager.userId }, as(pro)),
      'permission_denied',
    );
    const s = await call<{
      hyaluronidaseGuardian: { id: string } | null;
      escalationMinutes: number;
      candidates: { id: string }[];
    }>(
      h,
      'stock.settings.update',
      { hyaluronidaseGuardianId: manager.userId, escalationMinutes: 15 },
      as(c.owner),
    );
    expect(s).toMatchObject({
      hyaluronidaseGuardian: { id: manager.userId },
      escalationMinutes: 15,
      currency: 'BRL',
    });
    expect(s.candidates.map((x) => x.id).sort()).toEqual([c.owner.userId, manager.userId].sort());
    // The minimum is raised to 2 packages: one package is now a breach.
    await call(
      h,
      'stock.rules.set',
      { productId: hyalId, minPackages: 2, reorderPointPackages: 2 },
      as(manager),
    );
    const out = await check();
    expect(out.opened.hyaluronidase).toBe(1);
    const [a] = await alerts({ kind: 'hyaluronidase_low' });
    expect(a!.data).toMatchObject({ state: 'low', usablePackages: 1, minPackages: 2 });
    const first = (await notes('stock.hyaluronidase_low')).filter((n) => n.source_id === `${a!.id}:0`);
    expect(first.map((n) => n.user_id)).toEqual([manager.userId]);
    expect(new Date(a!.nextEscalationAt!).getTime() - h.services.now().getTime()).toBeLessThanOrEqual(
      15 * 60_000 + 5_000,
    );
    await sys(
      sql`update stock_alerts set next_escalation_at = now() - interval '1 minute' where id = ${a!.id}`,
    );
    await escalateStockAlerts(h.services);
    const second = (await notes('stock.hyaluronidase_low')).filter((n) => n.source_id === `${a!.id}:1`);
    expect(new Set(second.map((n) => n.user_id))).toEqual(new Set([c.owner.userId, manager.userId]));
    // No hyaluronic acid in stock any more: the rule no longer applies and the alert resolves.
    const [filler] = (
      await call<{ items: { id: string }[] }>(h, 'stock.lots.search', { productId: fillerId }, as(c.owner))
    ).items;
    await call(
      h,
      'stock.lots.adjust',
      { lotId: filler!.id, kind: 'discard', quantity: -5, reason: 'Teste de descarte' },
      as(c.owner),
    );
    await check();
    const [resolved] = await alerts({ kind: 'hyaluronidase_low', status: 'resolved' });
    expect(resolved).toMatchObject({ id: a!.id, resolution: 'no_fillers' });
  });

  it('reception and professionals see alerts but cannot change the rules or settings', async () => {
    expect(
      (await call<{ items: Alert[] }>(h, 'stock.alerts.list', { status: 'resolved' }, as(rec))).items.length,
    ).toBeGreaterThan(0);
    await expectCode(
      call(h, 'stock.rules.set', { productId: hyalId, minPackages: 0, reorderPointPackages: 0 }, as(rec)),
      'permission_denied',
    );
    await expectCode(
      call(h, 'stock.settings.update', { escalationMinutes: 30 }, as(rec)),
      'permission_denied',
    );
  });
});

describe('minimums', () => {
  it('opens one episode per product (and per location with its own rule) and resolves it when restocked', async () => {
    const toxinLot = await receive(toxinId, 'TX-1', day(300), 1);
    const shelf = await call<{ id: string }>(
      h,
      'stock.locations.create',
      { name: 'Geladeira 2' },
      as(c.owner),
    );
    await call(
      h,
      'stock.rules.set',
      { productId: fillerId, locationId: shelf.id, minPackages: 1, reorderPointPackages: 1 },
      as(manager),
    );
    await receive(fillerId, 'AH-2', day(400), 3);
    const out = await check();
    // The toxin's episode is already open: it had no stock at all since the first check.
    expect(out.opened.belowMinimum).toBe(1);
    const open = await alerts({ kind: 'below_minimum' });
    expect(open.map((a) => a.productId).sort()).toEqual([fillerId, toxinId].sort());
    expect(open.find((a) => a.productId === toxinId)).toMatchObject({
      href: `/estoque/produtos/${toxinId}`,
      data: { usablePackages: 1, minPackages: 2 },
    });
    expect(open.find((a) => a.productId === fillerId)!.data).toMatchObject({
      locationName: 'Geladeira 2',
      minPackages: 1,
    });
    const sent = await notes('stock.below_minimum');
    expect(sent.filter((n) => n.link === `/estoque/produtos/${toxinId}`).map((n) => n.title)).toContain(
      'Toxina 100 U abaixo do mínimo',
    );
    expect(await check()).toMatchObject({ opened: { belowMinimum: 0 } });
    const o = await call<Overview>(h, 'stock.overview', { filter: 'below_minimum' }, as(c.owner));
    expect(o.items.map((i) => i.id)).toContain(toxinId);
    expect(
      o.items.find((i) => i.id === fillerId)?.byLocation.find((b) => b.locationId === shelf.id)?.belowMinimum,
    ).toBe(true);

    await receive(toxinId, 'TX-1', day(300), 1);
    const rules = await call<{ items: { id: string; locationId: string | null }[] }>(
      h,
      'stock.rules.list',
      { productId: fillerId },
      as(manager),
    );
    await call(
      h,
      'stock.rules.remove',
      { ruleId: rules.items.find((r) => r.locationId === shelf.id)!.id, reason: 'Geladeira desativada' },
      as(manager),
    );
    await check();
    // (Hyaluronidase's own minimum alert was superseded by the safety rule once hyaluronic acid was back in stock.)
    const all = await alerts({ kind: 'below_minimum', status: 'resolved' });
    expect(all.find((a) => a.productId === hyalId)?.resolution).toBe('superseded');
    const resolved = all.filter((a) => a.productId !== hyalId);
    expect(resolved.map((a) => [a.productId, a.resolution]).sort()).toEqual(
      [
        [fillerId, 'rule_removed'],
        [toxinId, 'stock_restored'],
      ].sort(),
    );
    // A new drop opens a new episode.
    await call(
      h,
      'stock.lots.adjust',
      { lotId: toxinLot, kind: 'discard', quantity: -100, reason: 'Frasco danificado' },
      as(c.owner),
    );
    await check();
    expect((await alerts({ kind: 'below_minimum' })).map((a) => a.productId)).toEqual([toxinId]);
    // The removed rule is soft deleted and can be restored.
    await call(
      h,
      'stock.rules.restore',
      { ruleId: rules.items.find((r) => r.locationId === shelf.id)!.id },
      as(manager),
    );
    expect(
      (await call<{ items: unknown[] }>(h, 'stock.rules.list', { productId: fillerId }, as(manager))).items,
    ).toHaveLength(1);
  });
});

describe('expiry', () => {
  let soonLot: string;
  let laterLot: string;

  it('alerts each lot once, in the tightest threshold it is within', async () => {
    soonLot = await receive(toxinId, 'TX-SOON', day(20), 1);
    laterLot = await receive(toxinId, 'TX-LATER', day(75), 1);
    const before = (await notes('stock.expiry')).length;
    const out = await check();
    expect(out.opened.expiring).toBe(2);
    const open = await alerts({ kind: 'expiring' });
    expect(open.map((a) => [a.lotId, a.thresholdDays]).sort()).toEqual(
      [
        [soonLot, 30],
        [laterLot, 90],
      ].sort(),
    );
    expect(open.find((a) => a.lotId === soonLot)!.href).toBe(`/estoque/lotes/${soonLot}`);
    const sent = (await notes('stock.expiry')).slice(before);
    // One notification per threshold, to each person who manages alerts.
    expect(sent).toHaveLength(4);
    expect(new Set(sent.map((n) => n.link))).toEqual(
      new Set([`/estoque/lotes/${soonLot}`, `/estoque/lotes/${laterLot}`]),
    );
    expect(sent.find((n) => n.link === `/estoque/lotes/${soonLot}`)!.title).toBe(
      'Toxina 100 U (TX-SOON) vence em até 30 dias',
    );
    // Idempotent.
    expect(await check()).toMatchObject({ opened: { expiring: 0, expired: 0 }, notified: 0 });
    expect((await notes('stock.expiry')).length).toBe(before + 4);
    const o = await call<Overview>(h, 'stock.overview', {}, as(c.owner));
    expect(o.counts).toMatchObject({ expiring30: 1, expiring90: 1, expiredLots: 0 });
    // FEFO: the lot that expires first is used first.
    expect(o.items.find((i) => i.id === toxinId)?.useFirst?.code).toBe('TX-SOON');
    const pick = await call<{ suggested: { code: string } | null; lots: { code: string }[] }>(
      h,
      'stock.lots.fefo',
      { productId: toxinId },
      as(pro),
    );
    expect(pick.suggested?.code).toBe('TX-SOON');
    expect(pick.lots.map((l) => l.code)).toEqual(['TX-SOON', 'TX-LATER', 'TX-1']);
  });

  it('the daily sweep enqueues one check per unit and local day', async () => {
    const out = await sweepStockClinics(h.services);
    expect(out.enqueued).toBeGreaterThanOrEqual(1);
    const jobs = h.jobs
      .take('purchasing.stock_check')
      .filter((j) => (j.data as { clinicId: string }).clinicId === c.clinicId);
    expect(jobs.at(-1)!.data).toMatchObject({ organizationId: c.orgId, window: `day-${day(0)}` });
  });

  it('as days pass: the tighter threshold supersedes the looser one, expired lots are alerted and blocked', async () => {
    // Three weeks later (the calendar moves; the lots' dates are what count).
    await sys(sql`update stock_lots set expires_on = ${day(-1)}::date where id = ${soonLot}`);
    await sys(sql`update stock_lots set expires_on = ${day(54)}::date where id = ${laterLot}`);
    const out = await check();
    expect(out.opened).toMatchObject({ expired: 1, expiring: 1 });
    const open = await alerts({});
    expect(open.filter((a) => a.lotId === soonLot).map((a) => a.kind)).toEqual(['expired']);
    expect(open.filter((a) => a.lotId === laterLot).map((a) => a.thresholdDays)).toEqual([60]);
    const superseded = (await alerts({ status: 'resolved', kind: 'expiring' }))
      .filter((a) => a.resolution === 'superseded')
      .map((a) => a.lotId);
    expect(superseded.sort()).toEqual([soonLot, laterLot].sort());
    const expiredNote = (await notes('stock.expiry')).find(
      (n) => n.link === `/estoque/lotes/${soonLot}` && n.title.startsWith('Lote vencido'),
    );
    expect(expiredNote?.title).toBe('Lote vencido em estoque: Toxina 100 U (TX-SOON)');
    expect(await check()).toMatchObject({ opened: { expiring: 0, expired: 0 }, notified: 0 });
    const o = await call<Overview>(h, 'stock.overview', { filter: 'expired' }, as(c.owner));
    expect(o.items.map((i) => i.id)).toEqual([toxinId]);
    expect(o.counts.expiredLots).toBe(1);
    // Blocked: never picked, never transferred; only discarded with a reason.
    const pick = await call<{ suggested: { code: string } | null }>(
      h,
      'stock.lots.fefo',
      { productId: toxinId },
      as(c.owner),
    );
    expect(pick.suggested?.code).toBe('TX-LATER');
    const usable = await call<{ items: { code: string }[] }>(
      h,
      'stock.lots.search',
      { productId: toxinId, usable: true },
      as(c.owner),
    );
    expect(usable.items.map((l) => l.code)).not.toContain('TX-SOON');
    const expired = await call<{ items: { code: string }[] }>(
      h,
      'stock.lots.search',
      { expired: true },
      as(c.owner),
    );
    expect(expired.items.map((l) => l.code)).toEqual(['TX-SOON']);
    await expectCode(
      call(
        h,
        'stock.lots.transfer',
        { lotId: soonLot, toClinicId: c.clinicIds[1], packages: 1, reason: 'Levar para o Sul' },
        as(c.owner),
      ),
      'lot_expired',
    );
    const b = await call<{
      items: { source: string; kind: string; href: string; params: Record<string, unknown> }[];
    }>(h, 'briefing.daily', { clinicId: c.clinicId }, as(c.owner));
    expect(b.items.find((i) => i.kind === 'stock.expired')).toMatchObject({
      href: '/estoque?aba=lotes&validade=vencidos',
      params: { count: 1 },
    });
    await call(
      h,
      'stock.lots.adjust',
      { lotId: soonLot, kind: 'expiry', quantity: -100, reason: 'Vencido, descartado' },
      as(c.owner),
    );
    await check();
    const rows = await sys<{ status: string; resolution: string }>(
      sql`select status, resolution from stock_alerts where lot_id = ${soonLot} and kind = 'expired'`,
    );
    expect(rows).toEqual([{ status: 'resolved', resolution: 'lot_removed' }]);
  });
});

describe('stock locations', () => {
  it('an archived location is listed apart and can be restored by whoever manages locations', async () => {
    const box = await call<{ id: string }>(h, 'stock.locations.create', { name: 'Armário 3' }, as(c.owner));
    await call(h, 'stock.locations.archive', { locationId: box.id, reason: 'Armário retirado' }, as(c.owner));
    const live = await call<{ items: { id: string }[] }>(h, 'stock.locations.list', {}, as(c.owner));
    expect(live.items.map((l) => l.id)).not.toContain(box.id);
    const archived = await call<{ items: { id: string; archivedReason: string | null }[] }>(
      h,
      'stock.locations.list',
      { archived: true },
      as(c.owner),
    );
    expect(archived.items.find((l) => l.id === box.id)).toMatchObject({ archivedReason: 'Armário retirado' });
    await expectCode(
      call(h, 'stock.locations.restore', { locationId: box.id }, as(rec)),
      'permission_denied',
    );
    const restored = await call<{ id: string; active: boolean }>(
      h,
      'stock.locations.restore',
      { locationId: box.id },
      as(c.owner),
    );
    expect(restored).toMatchObject({ id: box.id, active: true });
    // Restoring again changes nothing.
    await call(h, 'stock.locations.restore', { locationId: box.id }, as(c.owner));
    const again = await call<{ items: { id: string; archivedReason: string | null }[] }>(
      h,
      'stock.locations.list',
      {},
      as(c.owner),
    );
    expect(again.items.find((l) => l.id === box.id)).toMatchObject({ archivedReason: null });
    await expectCode(
      call(h, 'stock.locations.restore', { locationId: '00000000-0000-4000-8000-000000000000' }, as(c.owner)),
      'not_found',
    );
    const trail = await sys<{ before: unknown; after: unknown }>(
      sql`select before, after from audit_events where action = 'stock.locations.restore' and target_id = ${box.id} and before is not null`,
    );
    expect(trail).toEqual([
      { before: { archived: true, reason: 'Armário retirado' }, after: { archived: false } },
    ]);
  });
});
