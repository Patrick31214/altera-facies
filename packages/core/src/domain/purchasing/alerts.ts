import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, purchaseOrders, stockAlerts, suppliers } from '@af/db';
import { defineAction } from '../../actions/define';
import { AppError } from '../../errors';
import { defineBriefingSource, type BriefingItem } from '../../platform/briefing';
import { clinicChannel } from '../../platform/realtime';
import { clinicOf, orgOf } from '../clinical/shared';
import { displayNames } from '../emergency/people';
import { iso, pageLimit, readCursor, S, zId, zIso, zPageInput } from '../shared';
import { PURCHASING_PERMISSIONS as P } from './permissions';
import { HREF, isoN, TAGS } from './shared';
import { loadClinicStock } from './state';

/**
 * Stock alerts as people see them (the watch in ./watch.ts opens and resolves them): the list,
 * acknowledging (which stops the escalation of an urgent alert; it stays visible until the stock is
 * restored), and the stock items of the Daily Briefing.
 */
const unit = { auth: 'session' as const, tenant: 'clinic' as const, tags: TAGS };

type AlertRow = typeof stockAlerts.$inferSelect;

const zAlert = z.object({
  id: zId(),
  kind: z.enum(['expiring', 'expired', 'below_minimum', 'hyaluronidase_low']),
  severity: z.enum(['info', 'attention', 'urgent']),
  status: z.enum(['open', 'acknowledged', 'resolved']),
  productId: zId().nullable(),
  lotId: zId().nullable(),
  thresholdDays: z.number().int().nullable(),
  openedAt: zIso(),
  acknowledgedAt: zIso().nullable(),
  acknowledgedBy: z.object({ id: zId(), name: z.string() }).nullable(),
  acknowledgeNote: z.string().nullable(),
  resolvedAt: zIso().nullable(),
  resolution: z
    .enum(['stock_restored', 'lot_depleted', 'lot_removed', 'no_fillers', 'rule_removed', 'superseded'])
    .nullable(),
  escalationLevel: z.number().int(),
  nextEscalationAt: zIso().nullable(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  href: z.string(),
});

export function alertHref(a: Pick<AlertRow, 'kind' | 'lotId' | 'productId'>): string {
  if (a.kind === 'hyaluronidase_low') return HREF.hyaluronidase;
  if ((a.kind === 'expiring' || a.kind === 'expired') && a.lotId) return HREF.lot(a.lotId);
  if (a.productId) return HREF.product(a.productId);
  return HREF.alerts;
}

function alertOut(a: AlertRow, names: Map<string, string>): z.infer<typeof zAlert> {
  return {
    id: a.id,
    kind: a.kind,
    severity: a.severity,
    status: a.status,
    productId: a.productId,
    lotId: a.lotId,
    thresholdDays: a.thresholdDays,
    openedAt: iso(a.openedAt),
    acknowledgedAt: isoN(a.acknowledgedAt),
    acknowledgedBy: a.acknowledgedBy
      ? { id: a.acknowledgedBy, name: names.get(a.acknowledgedBy) ?? '' }
      : null,
    acknowledgeNote: a.acknowledgeNote,
    resolvedAt: isoN(a.resolvedAt),
    resolution: a.resolution,
    escalationLevel: a.escalationLevel,
    nextEscalationAt: isoN(a.nextEscalationAt),
    data: a.data,
    href: alertHref(a),
  };
}

export const listAlerts = defineAction({
  ...unit,
  id: 'stock.alerts.list',
  method: 'GET',
  path: '/stock/alerts',
  summary: S('Alertas de estoque da unidade', 'Stock alerts of the unit', 'Alertas de stock de la unidad'),
  permission: P.ALERT_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    /** `active` (default): open and acknowledged. */
    status: z.enum(['active', 'open', 'acknowledged', 'resolved']).optional(),
    kind: z.enum(['expiring', 'expired', 'below_minimum', 'hyaluronidase_low']).optional(),
    productId: zId().optional(),
    lotId: zId().optional(),
  }),
  output: z.object({ items: z.array(zAlert), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const status = input.status ?? 'active';
    const rows = await ctx.tx
      .select()
      .from(stockAlerts)
      .where(
        and(
          eq(stockAlerts.clinicId, clinicOf(ctx)),
          isNull(stockAlerts.deletedAt),
          status === 'active' ? ne(stockAlerts.status, 'resolved') : eq(stockAlerts.status, status),
          input.kind ? eq(stockAlerts.kind, input.kind) : undefined,
          input.productId ? eq(stockAlerts.productId, input.productId) : undefined,
          input.lotId ? eq(stockAlerts.lotId, input.lotId) : undefined,
          cursor
            ? sql`(${stockAlerts.openedAt}, ${stockAlerts.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(stockAlerts.openedAt), desc(stockAlerts.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const names = await displayNames(
      ctx.tx,
      page.map((a) => a.acknowledgedBy),
    );
    const last = page[page.length - 1];
    return {
      items: page.map((a) => alertOut(a, names)),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.openedAt), last.id]) : null,
    };
  },
});

export const acknowledgeAlert = defineAction({
  ...unit,
  id: 'stock.alerts.acknowledge',
  method: 'POST',
  path: '/stock/alerts/{alertId}/acknowledge',
  summary: S(
    'Confirmar que viu um alerta de estoque',
    'Acknowledge a stock alert',
    'Confirmar que vio una alerta de stock',
  ),
  permission: P.ALERT_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ alertId: zId(), note: z.string().trim().max(500).optional() }),
  output: zAlert,
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const [a] = await ctx.tx
      .select()
      .from(stockAlerts)
      .where(
        and(
          eq(stockAlerts.id, input.alertId),
          eq(stockAlerts.clinicId, clinicId),
          isNull(stockAlerts.deletedAt),
        ),
      )
      .for('update');
    if (!a) throw new AppError('not_found', { details: { resource: 'stock_alert' } });
    if (a.status !== 'open') throw new AppError('invalid_state', { details: { status: a.status } });
    const now = ctx.services.now();
    const userId = ctx.actor!.userId;
    const [row] = await ctx.tx
      .update(stockAlerts)
      .set({
        status: 'acknowledged',
        acknowledgedAt: now,
        acknowledgedBy: userId,
        acknowledgeNote: input.note || null,
        nextEscalationAt: null,
        updatedAt: now,
        updatedBy: userId,
      })
      .where(eq(stockAlerts.id, a.id))
      .returning();
    await ctx.audit({
      action: 'stock.alerts.acknowledge',
      targetType: 'stock_alert',
      targetId: a.id,
      before: {
        status: a.status,
        escalationLevel: a.escalationLevel,
        nextEscalationAt: isoN(a.nextEscalationAt),
      },
      after: { status: 'acknowledged', note: input.note ?? null },
    });
    const orgId = orgOf(ctx);
    ctx.afterCommit(() =>
      ctx.services.realtime.publish(clinicChannel(orgId, clinicId, 'stock'), {
        type: 'stock.alerts.changed',
        data: { clinicId },
      }),
    );
    return alertOut(row!, await displayNames(ctx.tx, [userId]));
  },
});

export const alertActions = [listAlerts, acknowledgeAlert];

/** The Daily Briefing: the hyaluronidase rule first, then expired and expiring lots, minimums and late orders. */
defineBriefingSource({
  key: 'stock',
  // Stock alerts are what the briefing shows: whoever may read them (finance, for example, does not).
  permission: P.ALERT_READ,
  order: 40,
  async load(ctx, scope) {
    const stock = await loadClinicStock(ctx.tx, scope.orgId, scope.clinicId, ctx.services.now());
    const items: BriefingItem[] = [];
    const h = stock.hyaluronidase;
    if (h.state === 'low' || h.state === 'missing') {
      const [alert] = await ctx.tx
        .select({ id: stockAlerts.id, openedAt: stockAlerts.openedAt })
        .from(stockAlerts)
        .where(
          and(
            eq(stockAlerts.clinicId, scope.clinicId),
            eq(stockAlerts.kind, 'hyaluronidase_low'),
            ne(stockAlerts.status, 'resolved'),
            isNull(stockAlerts.deletedAt),
          ),
        );
      items.push({
        id: 'hyaluronidase',
        kind: h.state === 'missing' ? 'stock.hyaluronidase_missing' : 'stock.hyaluronidase_low',
        severity: 'urgent',
        params: { packages: h.best?.usablePackages ?? 0, min: h.best?.minPackages ?? 1 },
        href: HREF.hyaluronidase,
        at: alert ? iso(alert.openedAt) : null,
      });
    }
    const lots = stock.products.flatMap((s) => s.lots);
    const expired = lots.filter((l) => l.daysToExpiry < 0).length;
    if (expired)
      items.push({
        id: 'expired',
        kind: 'stock.expired',
        severity: 'attention',
        params: { count: expired },
        href: HREF.expired,
      });
    const soon = lots.filter((l) => l.daysToExpiry >= 0 && l.daysToExpiry <= 30).length;
    if (soon)
      items.push({
        id: 'expiring',
        kind: 'stock.expiring',
        severity: 'attention',
        params: { count: soon, days: 30 },
        href: HREF.expiring(30),
      });
    const below = stock.products.filter(
      (s) =>
        (s.status === 'below_minimum' || s.status === 'out') &&
        !(s.product.kind === 'hyaluronidase' && h.required),
    );
    if (below.length === 1)
      items.push({
        id: `min:${below[0]!.product.id}`,
        kind: 'stock.below_minimum_one',
        severity: 'attention',
        params: { product: below[0]!.product.name },
        href: HREF.product(below[0]!.product.id),
      });
    else if (below.length > 1)
      items.push({
        id: 'below_minimum',
        kind: 'stock.below_minimum',
        severity: 'attention',
        params: { count: below.length },
        href: HREF.belowMinimum,
      });
    const late = await ctx.tx
      .select({
        id: purchaseOrders.id,
        number: purchaseOrders.number,
        expectedOn: purchaseOrders.expectedOn,
        supplier: suppliers.name,
      })
      .from(purchaseOrders)
      .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
      .where(
        and(
          eq(purchaseOrders.clinicId, scope.clinicId),
          inArray(purchaseOrders.status, ['sent', 'partially_received']),
          isNull(purchaseOrders.deletedAt),
          sql`${purchaseOrders.expectedOn} < ${scope.date}::date`,
        ),
      )
      .orderBy(purchaseOrders.expectedOn)
      .limit(5);
    for (const o of late)
      items.push({
        id: `order:${o.id}`,
        kind: 'stock.order_late',
        severity: 'info',
        params: { number: o.number, supplier: o.supplier, expectedOn: o.expectedOn ?? '' },
        href: HREF.order(o.id),
      });
    return items;
  },
});
