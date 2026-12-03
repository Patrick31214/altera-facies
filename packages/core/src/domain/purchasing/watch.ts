import { and, asc, eq, gt, isNull, lte, ne, sql } from 'drizzle-orm';
import { clinics, newId, stockAlerts, withContext, type Tx } from '@af/db';
import type { Services } from '../../actions/types';
import { notify } from '../../platform/notifications';
import { clinicChannel } from '../../platform/realtime';
import { localDate, STOCK_CHECK_JOB } from '../clinical/stock';
import { holdersAt } from '../emergency/people';
import { expiryBucket } from './engine';
import { EXPIRY_CATEGORY, HYALURONIDASE_CATEGORY, MINIMUM_CATEGORY } from './messages';
import { PURCHASING_PERMISSIONS as P } from './permissions';
import { HREF } from './shared';
import { loadClinicStock, type ClinicStock } from './state';

/**
 * The stock watch (worker side, idempotent). A unit's check runs after every stock change (one per
 * unit and minute), once a day per unit (expiry moves with the calendar) and on settings changes:
 *
 * - Expiry: each lot gets one alert per threshold it enters (90/60/30 days by default; the tighter
 *   one supersedes the looser) and one when it expires (blocked for use). Alerts are unique per lot
 *   and threshold, so re-running the check never repeats them; people who manage stock alerts get
 *   one notification per threshold and run.
 * - Minimums: a product (or a location with its own rule) below its minimum opens an episode, which
 *   resolves by itself when the stock is restored; a new drop opens a new episode.
 * - The hard safety rule: a unit that stocks hyaluronic-acid products must keep hyaluronidase at or
 *   above its minimum. A breach alerts the unit's named responsible person at once (or, with none,
 *   everyone who manages stock alerts); every `escalationMinutes` without acknowledgement everyone who
 *   manages alerts is reminded, up to MAX_LEVEL (law 10). It resolves when the stock is restored.
 */
export const STOCK_WATCH_JOB = 'purchasing.stock_watch';
export const EXPIRY_SWEEP_JOB = 'purchasing.expiry_sweep';
export { STOCK_CHECK_JOB };

/** Reminders stop after this level; the alert stays on the overview and the Daily Briefing until resolved. */
export const MAX_ESCALATION_LEVEL = 5;

interface WatchCtx {
  readonly tx: Tx;
  readonly services: Services;
  afterCommit(fn: () => Promise<void>): void;
}

type AlertRow = typeof stockAlerts.$inferSelect;
type AlertInsert = typeof stockAlerts.$inferInsert;

export interface StockCheckResult {
  readonly opened: {
    readonly expiring: number;
    readonly expired: number;
    readonly belowMinimum: number;
    readonly hyaluronidase: number;
  };
  readonly resolved: number;
  readonly notified: number;
}

const T = (pt: string, en: string, es: string) => ({ 'pt-BR': pt, en, es });

async function runSystem<R>(services: Services, fn: (ctx: WatchCtx) => Promise<R>): Promise<R> {
  const after: (() => Promise<void>)[] = [];
  const out = await withContext(services.db, { scope: 'system' }, (tx) =>
    fn({ tx, services, afterCommit: (f) => after.push(f) }),
  );
  for (const f of after) await f().catch(() => undefined);
  return out;
}

/** Who manages the unit's stock alerts; with nobody, whoever can see the unit's stock (nobody is left unanswered). */
async function recipients(
  tx: Tx,
  orgId: string,
  clinicId: string,
): Promise<{ id: string; displayName: string }[]> {
  const managers = await holdersAt(tx, orgId, clinicId, P.ALERT_MANAGE);
  return managers.length ? managers : holdersAt(tx, orgId, clinicId, 'stock.lot.read');
}

/** Checks one unit's stock: opens, resolves and notifies alerts (see the module comment). */
export async function checkClinicStock(
  services: Services,
  orgId: string,
  clinicId: string,
): Promise<StockCheckResult> {
  return runSystem(services, async (ctx) => {
    // One check per unit at a time (stock changes, the daily sweep and settings may overlap).
    await ctx.tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`purchasing.stock_check:${clinicId}`}, 0))`,
    );
    const [clinic] = await ctx.tx
      .select({
        id: clinics.id,
        name: clinics.name,
        orgId: clinics.organizationId,
        deletedAt: clinics.deletedAt,
      })
      .from(clinics)
      .where(eq(clinics.id, clinicId));
    if (!clinic || clinic.orgId !== orgId || clinic.deletedAt)
      return {
        opened: { expiring: 0, expired: 0, belowMinimum: 0, hyaluronidase: 0 },
        resolved: 0,
        notified: 0,
      };
    const now = services.now();
    const stock = await loadClinicStock(ctx.tx, orgId, clinicId, now);
    const people = await recipients(ctx.tx, orgId, clinicId);
    const expiry = await checkExpiry(ctx, stock, people, now);
    const minimum = await checkMinimums(ctx, stock, people, now);
    const hyal = await checkHyaluronidase(ctx, stock, clinic.name, now);
    const due = await escalateDue(ctx, now, clinicId);
    const result = {
      opened: {
        expiring: expiry.expiring,
        expired: expiry.expired,
        belowMinimum: minimum.opened,
        hyaluronidase: hyal.opened,
      },
      resolved: expiry.resolved + minimum.resolved + hyal.resolved,
      notified: expiry.notified + minimum.notified + hyal.notified + due,
    };
    if (
      result.opened.expiring +
        result.opened.expired +
        result.opened.belowMinimum +
        result.opened.hyaluronidase +
        result.resolved >
      0
    ) {
      ctx.afterCommit(() =>
        services.realtime.publish(clinicChannel(orgId, clinicId, 'stock'), {
          type: 'stock.alerts.changed',
          data: { clinicId },
        }),
      );
    }
    return result;
  });
}

// ── Expiry ─────────────────────────────────────────────────────────────────────────────
async function checkExpiry(ctx: WatchCtx, stock: ClinicStock, people: { id: string }[], now: Date) {
  const rows: AlertInsert[] = [];
  for (const s of stock.products) {
    for (const lot of s.lots) {
      const bucket = expiryBucket(lot.daysToExpiry, stock.settings.expiryAlertDays);
      if (bucket === null) continue;
      rows.push({
        id: newId(),
        organizationId: stock.orgId,
        clinicId: stock.clinicId,
        kind: bucket === 0 ? 'expired' : 'expiring',
        severity: bucket === 0 || bucket <= 30 ? 'attention' : 'info',
        dedupeKey: bucket === 0 ? `expired:${lot.id}` : `expiry:${lot.id}:${bucket}`,
        productId: s.product.id,
        lotId: lot.id,
        thresholdDays: bucket,
        status: 'open',
        openedAt: now,
        lastNotifiedAt: now,
        data: {
          productName: s.product.name,
          lotCode: lot.code,
          expiresOn: lot.expiresOn,
          quantity: lot.quantity,
          stockUnit: s.product.stockUnit,
          daysToExpiry: lot.daysToExpiry,
        },
      });
    }
  }
  const created = rows.length
    ? await ctx.tx.insert(stockAlerts).values(rows).onConflictDoNothing().returning()
    : [];
  let resolved = 0;
  if (created.length) {
    // The tighter threshold (or the expiry itself) supersedes the looser alerts of the same lot.
    const tightest = new Map<string, number>();
    for (const a of created)
      tightest.set(a.lotId!, Math.min(tightest.get(a.lotId!) ?? Number.MAX_SAFE_INTEGER, a.thresholdDays!));
    for (const [lotId, days] of tightest) {
      const sup = await ctx.tx
        .update(stockAlerts)
        .set({
          status: 'resolved',
          resolvedAt: now,
          resolution: 'superseded',
          nextEscalationAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(stockAlerts.clinicId, stock.clinicId),
            eq(stockAlerts.lotId, lotId),
            eq(stockAlerts.kind, 'expiring'),
            ne(stockAlerts.status, 'resolved'),
            gt(stockAlerts.thresholdDays, days),
          ),
        )
        .returning({ id: stockAlerts.id });
      resolved += sup.length;
    }
  }
  // Lots used up, discarded, quarantined or removed: their expiry alerts are over.
  const gone = await ctx.tx.execute<{ id: string }>(sql`
    update stock_alerts a
       set status = 'resolved', resolved_at = ${now.toISOString()}::timestamptz, next_escalation_at = null, updated_at = ${now.toISOString()}::timestamptz,
           resolution = case when l.deleted_at is not null or l.status <> 'active' then 'lot_removed' else 'lot_depleted' end
      from stock_lots l
     where l.id = a.lot_id and a.clinic_id = ${stock.clinicId} and a.kind in ('expiring', 'expired') and a.status <> 'resolved' and a.deleted_at is null
       and (l.deleted_at is not null or l.status <> 'active' or l.quantity_remaining <= 0)
    returning a.id`);
  resolved += gone.rows.length;

  let notified = 0;
  const byBucket = new Map<number, AlertRow[]>();
  for (const a of created) byBucket.set(a.thresholdDays!, [...(byBucket.get(a.thresholdDays!) ?? []), a]);
  for (const [bucket, alerts] of [...byBucket.entries()].sort(([a], [b]) => a - b)) {
    const one = alerts.length === 1 ? alerts[0]! : null;
    const params = {
      count: alerts.length,
      days: bucket,
      product: String(one?.data.productName ?? ''),
      lot: String(one?.data.lotCode ?? ''),
      expiresOn: String(one?.data.expiresOn ?? ''),
    };
    const title =
      bucket === 0
        ? one
          ? T(
              'Lote vencido em estoque: {product} ({lot})',
              'Expired lot in stock: {product} ({lot})',
              'Lote vencido en stock: {product} ({lot})',
            )
          : T(
              '{count} lotes vencidos em estoque',
              '{count} expired lots in stock',
              '{count} lotes vencidos en stock',
            )
        : one
          ? T(
              '{product} ({lot}) vence em até {days} dias',
              '{product} ({lot}) expires within {days} days',
              '{product} ({lot}) vence en hasta {days} días',
            )
          : T(
              '{count} lotes vencem em até {days} dias',
              '{count} lots expire within {days} days',
              '{count} lotes vencen en hasta {days} días',
            );
    const body =
      bucket === 0
        ? T(
            'Lotes vencidos ficam bloqueados para uso. Descarte-os registrando o motivo.',
            'Expired lots are blocked for use. Discard them, recording the reason.',
            'Los lotes vencidos quedan bloqueados para su uso. Descártelos registrando el motivo.',
          )
        : T(
            'Use primeiro os lotes que vencem antes.',
            'Use the lots that expire first.',
            'Use primero los lotes que vencen antes.',
          );
    const ids = await notify(ctx, {
      userIds: people.map((p) => p.id),
      category: EXPIRY_CATEGORY.key,
      orgId: stock.orgId,
      clinicId: stock.clinicId,
      title,
      body,
      params,
      link: one ? HREF.lot(one.lotId!) : bucket === 0 ? HREF.expired : HREF.expiring(bucket),
      data: { alertIds: alerts.map((a) => a.id).slice(0, 50), thresholdDays: bucket },
      source: { type: 'stock_alert', id: alerts[0]!.id },
    });
    notified += ids.length;
  }
  return {
    expiring: created.filter((a) => a.kind === 'expiring').length,
    expired: created.filter((a) => a.kind === 'expired').length,
    resolved,
    notified,
  };
}

// ── Minimums ───────────────────────────────────────────────────────────────────────────
async function checkMinimums(ctx: WatchCtx, stock: ClinicStock, people: { id: string }[], now: Date) {
  const wanted = new Map<string, AlertInsert>();
  // Where hyaluronidase is mandatory its own (urgent) alert covers it.
  const covered = (kind: string) => kind === 'hyaluronidase' && stock.hyaluronidase.required;
  for (const s of stock.products) {
    if (covered(s.product.kind)) continue;
    const base = {
      organizationId: stock.orgId,
      clinicId: stock.clinicId,
      kind: 'below_minimum' as const,
      productId: s.product.id,
      status: 'open' as const,
      openedAt: now,
      lastNotifiedAt: now,
    };
    if (s.minPackages > 0 && s.usable + 1e-9 < s.minPackages * s.perPackage) {
      wanted.set(`min:${s.product.id}`, {
        ...base,
        id: newId(),
        severity: s.usable <= 0 ? 'urgent' : 'attention',
        dedupeKey: `min:${s.product.id}`,
        data: {
          productName: s.product.name,
          usablePackages: Math.round((s.usable / s.perPackage) * 1000) / 1000,
          minPackages: s.minPackages,
          locationName: null,
        },
      });
    }
    for (const b of s.byLocation) {
      if (!b.belowMinimum || !b.locationId) continue;
      wanted.set(`min:${s.product.id}:${b.locationId}`, {
        ...base,
        id: newId(),
        severity: 'attention',
        dedupeKey: `min:${s.product.id}:${b.locationId}`,
        data: {
          productName: s.product.name,
          usablePackages: Math.round((b.usable / s.perPackage) * 1000) / 1000,
          minPackages: b.minPackages,
          locationName: stock.locations.get(b.locationId) ?? null,
          locationId: b.locationId,
        },
      });
    }
  }
  const open = await ctx.tx
    .select()
    .from(stockAlerts)
    .where(
      and(
        eq(stockAlerts.clinicId, stock.clinicId),
        eq(stockAlerts.kind, 'below_minimum'),
        ne(stockAlerts.status, 'resolved'),
        isNull(stockAlerts.deletedAt),
      ),
    );
  let resolved = 0;
  for (const a of open) {
    const still = wanted.get(a.dedupeKey);
    if (still) {
      // Still below: keep the figures shown with the alert current.
      if (JSON.stringify(still.data) !== JSON.stringify(a.data))
        await ctx.tx
          .update(stockAlerts)
          .set({ data: still.data, severity: still.severity, updatedAt: now })
          .where(eq(stockAlerts.id, a.id));
      continue;
    }
    const s = stock.products.find((p) => p.product.id === a.productId);
    const [, , locationId] = a.dedupeKey.split(':');
    const stillRuled = s
      ? locationId
        ? s.byLocation.some((b) => b.locationId === locationId && (b.minPackages ?? 0) > 0)
        : s.minPackages > 0
      : false;
    const resolution =
      s && covered(s.product.kind) ? 'superseded' : stillRuled ? 'stock_restored' : 'rule_removed';
    await ctx.tx
      .update(stockAlerts)
      .set({ status: 'resolved', resolvedAt: now, resolution, nextEscalationAt: null, updatedAt: now })
      .where(eq(stockAlerts.id, a.id));
    resolved++;
  }
  const fresh = [...wanted.values()].filter((w) => !open.some((a) => a.dedupeKey === w.dedupeKey));
  const created = fresh.length
    ? await ctx.tx.insert(stockAlerts).values(fresh).onConflictDoNothing().returning()
    : [];
  let notified = 0;
  for (const a of created) {
    const where = a.data.locationName ? T(' em {location}', ' at {location}', ' en {location}') : null;
    const ids = await notify(ctx, {
      userIds: people.map((p) => p.id),
      category: MINIMUM_CATEGORY.key,
      orgId: stock.orgId,
      clinicId: stock.clinicId,
      title: where
        ? T(
            '{product} abaixo do mínimo em {location}',
            '{product} below minimum at {location}',
            '{product} por debajo del mínimo en {location}',
          )
        : T('{product} abaixo do mínimo', '{product} below minimum', '{product} por debajo del mínimo'),
      body: T(
        '{packages} embalagem(ns) utilizável(is); o mínimo é {min}.',
        '{packages} usable package(s); the minimum is {min}.',
        '{packages} envase(s) utilizable(s); el mínimo es {min}.',
      ),
      params: {
        product: String(a.data.productName),
        location: String(a.data.locationName ?? ''),
        packages: Number(a.data.usablePackages ?? 0),
        min: Number(a.data.minPackages ?? 0),
      },
      link: HREF.product(a.productId!),
      data: { alertId: a.id, productId: a.productId },
      source: { type: 'stock_alert', id: a.id },
    });
    notified += ids.length;
  }
  return { opened: created.length, resolved, notified };
}

// ── Hyaluronidase (the hard safety rule) ───────────────────────────────────────────────
async function checkHyaluronidase(ctx: WatchCtx, stock: ClinicStock, clinicName: string, now: Date) {
  const h = stock.hyaluronidase;
  const breach = h.state === 'low' || h.state === 'missing';
  const [open] = await ctx.tx
    .select()
    .from(stockAlerts)
    .where(
      and(
        eq(stockAlerts.clinicId, stock.clinicId),
        eq(stockAlerts.kind, 'hyaluronidase_low'),
        ne(stockAlerts.status, 'resolved'),
        isNull(stockAlerts.deletedAt),
      ),
    )
    .for('update');
  const data = {
    state: h.state,
    usablePackages: h.best?.usablePackages ?? 0,
    minPackages: h.best?.minPackages ?? 1,
    productName: h.best?.name ?? null,
  };
  if (!breach) {
    if (!open) return { opened: 0, resolved: 0, notified: 0 };
    await ctx.tx
      .update(stockAlerts)
      .set({
        status: 'resolved',
        resolvedAt: now,
        resolution: h.state === 'not_required' ? 'no_fillers' : 'stock_restored',
        nextEscalationAt: null,
        data: { ...open.data, ...data },
        updatedAt: now,
      })
      .where(eq(stockAlerts.id, open.id));
    return { opened: 0, resolved: 1, notified: 0 };
  }
  if (open) {
    if (open.data.state !== data.state || open.data.usablePackages !== data.usablePackages)
      await ctx.tx
        .update(stockAlerts)
        .set({ data: { ...open.data, ...data }, updatedAt: now })
        .where(eq(stockAlerts.id, open.id));
    return { opened: 0, resolved: 0, notified: 0 };
  }
  const [created] = await ctx.tx
    .insert(stockAlerts)
    .values({
      id: newId(),
      organizationId: stock.orgId,
      clinicId: stock.clinicId,
      kind: 'hyaluronidase_low',
      severity: 'urgent',
      dedupeKey: 'hyaluronidase',
      status: 'open',
      openedAt: now,
      data: { ...data, clinicName },
    })
    .onConflictDoNothing()
    .returning();
  if (!created) return { opened: 0, resolved: 0, notified: 0 };
  const notified = await callLevel(ctx, created, 0, now);
  return { opened: 1, resolved: 0, notified };
}

/** Who is alerted at `level`: 0 the named responsible person (if they still manage alerts), else everyone who does. */
export async function hyaluronidasePlan(
  tx: Tx,
  alert: AlertRow,
  level: number,
): Promise<{ userIds: string[]; escalationMinutes: number; hasNext: boolean }> {
  const [s] = await tx
    .execute<{ guardian: string | null; minutes: number }>(
      sql`select hyaluronidase_guardian_id as guardian, escalation_minutes as minutes from stock_settings where clinic_id = ${alert.clinicId} and deleted_at is null`,
    )
    .then((r) => r.rows);
  const minutes = s?.minutes ?? 60;
  const people = await recipients(tx, alert.organizationId, alert.clinicId);
  const guardian = s?.guardian && people.some((p) => p.id === s.guardian) ? s.guardian : null;
  const userIds = level === 0 && guardian ? [guardian] : people.map((p) => p.id);
  return { userIds, escalationMinutes: minutes, hasNext: level < MAX_ESCALATION_LEVEL };
}

async function callLevel(ctx: WatchCtx, alert: AlertRow, level: number, now: Date): Promise<number> {
  const plan = await hyaluronidasePlan(ctx.tx, alert, level);
  const params = {
    clinic: String(alert.data.clinicName ?? ''),
    packages: Number(alert.data.usablePackages ?? 0),
    min: Number(alert.data.minPackages ?? 1),
    minutes: Math.round((now.getTime() - alert.openedAt.getTime()) / 60_000),
  };
  const ids = await notify(ctx, {
    userIds: plan.userIds,
    category: HYALURONIDASE_CATEGORY.key,
    orgId: alert.organizationId,
    clinicId: alert.clinicId,
    title:
      level === 0
        ? T(
            'Hialuronidase abaixo do mínimo · {clinic}',
            'Hyaluronidase below minimum · {clinic}',
            'Hialuronidasa por debajo del mínimo · {clinic}',
          )
        : T(
            'Sem resposta há {minutes} min: hialuronidase abaixo do mínimo · {clinic}',
            'No answer for {minutes} min: hyaluronidase below minimum · {clinic}',
            'Sin respuesta hace {minutes} min: hialuronidasa por debajo del mínimo · {clinic}',
          ),
    body: T(
      'A unidade usa ácido hialurônico e tem {packages} embalagem(ns) de hialuronidase utilizável(is); o mínimo é {min}. Reponha e confirme que viu o alerta.',
      'The unit uses hyaluronic acid and has {packages} usable package(s) of hyaluronidase; the minimum is {min}. Restock and acknowledge the alert.',
      'La unidad usa ácido hialurónico y tiene {packages} envase(s) utilizable(s) de hialuronidasa; el mínimo es {min}. Reponga y confirme que vio la alerta.',
    ),
    params,
    link: HREF.hyaluronidase,
    priority: 'urgent',
    data: { alertId: alert.id, level },
    source: { type: 'stock_alert', id: `${alert.id}:${level}` },
  });
  await ctx.tx
    .update(stockAlerts)
    .set({
      escalationLevel: level,
      lastNotifiedAt: now,
      nextEscalationAt: plan.hasNext ? new Date(now.getTime() + plan.escalationMinutes * 60_000) : null,
      updatedAt: now,
    })
    .where(eq(stockAlerts.id, alert.id));
  return ids.length;
}

/** Escalates the open (unacknowledged) urgent alerts that are due, in one unit or everywhere. */
async function escalateDue(ctx: WatchCtx, now: Date, clinicId?: string): Promise<number> {
  const due = await ctx.tx
    .select()
    .from(stockAlerts)
    .where(
      and(
        eq(stockAlerts.status, 'open'),
        lte(stockAlerts.nextEscalationAt, now),
        isNull(stockAlerts.deletedAt),
        clinicId ? eq(stockAlerts.clinicId, clinicId) : undefined,
      ),
    )
    .orderBy(asc(stockAlerts.nextEscalationAt))
    .limit(200)
    .for('update', { skipLocked: true });
  let notified = 0;
  for (const a of due)
    notified += await callLevel(ctx, a, Math.min(a.escalationLevel + 1, MAX_ESCALATION_LEVEL), now);
  return notified;
}

/** The periodic job: escalates every due urgent alert (law 10). Idempotent: a called level is never called twice. */
export async function escalateStockAlerts(services: Services): Promise<{ notified: number }> {
  return runSystem(services, async (ctx) => ({ notified: await escalateDue(ctx, services.now()) }));
}

/**
 * The daily sweep: enqueues one check per unit with stock or open alerts, keyed by the unit's local
 * date (expiry moves with the calendar), so each unit is checked once per local day.
 */
export async function sweepStockClinics(services: Services): Promise<{ enqueued: number }> {
  const now = services.now();
  let cursor = '00000000-0000-0000-0000-000000000000';
  let enqueued = 0;
  for (;;) {
    const batch = await withContext(services.db, { scope: 'system' }, (tx) =>
      tx
        .select({ id: clinics.id, orgId: clinics.organizationId, timeZone: clinics.timeZone })
        .from(clinics)
        .where(
          and(
            isNull(clinics.deletedAt),
            gt(clinics.id, cursor),
            sql`(exists (select 1 from stock_lots l where l.clinic_id = ${clinics.id} and l.status = 'active' and l.quantity_remaining > 0 and l.deleted_at is null)
                 or exists (select 1 from stock_alerts a where a.clinic_id = ${clinics.id} and a.status <> 'resolved' and a.deleted_at is null))`,
          ),
        )
        .orderBy(asc(clinics.id))
        .limit(500),
    );
    for (const c of batch) {
      await services.jobs.enqueue(STOCK_CHECK_JOB, {
        organizationId: c.orgId,
        clinicId: c.id,
        window: `day-${localDate(now, c.timeZone)}`,
      });
      enqueued++;
    }
    if (batch.length < 500) break;
    cursor = batch[batch.length - 1]!.id;
  }
  return { enqueued };
}
