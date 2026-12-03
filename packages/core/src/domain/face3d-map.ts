import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { facePlannedPoints, faceReconstructions, faceResultFiles, newId, products, recordApplications, stockLots, treatmentSessions, users, type Tx } from '@af/db';
import { anchorPoint, isValidAnchor, readHeadGlb } from '@af/face3d';
import { defineAction } from '../actions/define';
import type { ActionContext, Services } from '../actions/types';
import { AppError } from '../errors';
import { storageOf } from '../face3d/views';
import { openJson, sealJson } from './clinical/crypto';
import { type PRODUCT_KINDS, zProductKind, zStockUnit } from './clinical/catalog';
import { onRecordCreated } from './clinical/records';
import { patientFor } from './face3d-clinical';
import { S, iso, requireActor, zId, zIso, zReason } from './shared';

/**
 * Build 3B · the Smart Face Map: points planned on the 3D face for a treatment session, with product, units or
 * ml, depth, technique and lot. Planned points never become treatment by themselves: the professional reviews
 * them as a record draft and saves it through the clinical records (Build 2's `records.create`); the points that
 * record applied are then marked applied (law 8). Clinical content is sealed per field (law 17).
 */
const TAGS = ['face3d', 'smart-face-map'];
const unit = { auth: 'session' as const, tenant: 'clinic' as const, tags: TAGS };
const ownTarget = (_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>) => ({
  kind: 'own' as const,
  orgId: ctx.tenant.orgId as string,
  clinicId: ctx.tenant.clinicId,
  ownerUserId: ctx.actor?.userId ?? '',
});

/** Label letter per product family ("T1", "F2"…). */
export const LABEL_PREFIX: Record<(typeof PRODUCT_KINDS)[number], string> = {
  toxin: 'T',
  filler: 'F',
  biostimulator: 'B',
  hyaluronidase: 'H',
  skinbooster: 'S',
  anesthetic: 'A',
  other: 'O',
};
/** The iPhone app knows these product kinds; the others are sent as "other". */
const IOS_KINDS = new Set(['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'other']);

/**
 * ARKit face-anchor space of the iPhone mirror: the iOS app's own catalog places the procerus (between the
 * brows, at the glabella) at (0, 0.038, 0.06) m. Head and anchor space share axes and units (metres, +Y up,
 * +Z out of the face), so a point's site is its offset from the head's glabella landmark plus that position;
 * the app then binds it to the nearest vertex of the live face. An estimate, labelled as such in the app.
 */
export const ARKIT_GLABELLA: readonly [number, number, number] = [0, 0.038, 0.06];

const zAnchor = z.object({
  vertices: z.tuple([z.number().int().min(0), z.number().int().min(0), z.number().int().min(0)]),
  barycentric: z.tuple([z.number().min(-1e-6), z.number().min(-1e-6), z.number().min(-1e-6)]),
  depthMm: z.number().min(0).max(40),
});
const zQuantity = z.object({ value: z.number().positive().max(10_000), unit: zStockUnit() });
const zPointFields = {
  regionId: z.string().regex(/^[a-z][a-z0-9_]*$/).max(60),
  side: z.enum(['left', 'right', 'bilateral', 'midline']),
  productKind: zProductKind(),
  productId: zId().nullish(),
  productName: z.string().trim().max(160).nullish(),
  lotId: zId().nullish(),
  quantity: zQuantity,
  depth: z.string().trim().max(80).nullish(),
  technique: z.string().trim().max(120).nullish(),
  targetMuscleId: z.string().regex(/^[a-z][a-z0-9_]*$/).max(60).nullish(),
  notes: z.string().trim().max(1000).nullish(),
  anchor: zAnchor,
  reconstructionId: zId().nullish(),
};

interface Content {
  productName: string | null;
  quantity: { value: number; unit: 'U' | 'ml' | 'vial' };
  depth: string | null;
  technique: string | null;
  lotCode: string | null;
  notes: string | null;
  targetMuscleId: string | null;
  /** Injection sites in ARKit face-anchor space (metres), for the iPhone mirror. */
  sites: number[][];
}

/** The iOS `PlannedPoint`, plus the web Studio's fields (unknown keys are ignored by the app). */
export const zPlannedPoint = z.object({
  id: zId(),
  label: z.string(),
  regionId: z.string(),
  side: z.enum(['left', 'right', 'bilateral', 'midline']),
  productKind: z.string(),
  productId: zId().nullable(),
  productName: z.string().nullable(),
  quantity: zQuantity,
  depth: z.string().nullable(),
  technique: z.string().nullable(),
  sites: z.array(z.array(z.number())),
  targetMuscleId: z.string().nullable(),
  plannedBy: z.string().nullable(),
  lotId: zId().nullable(),
  lotCode: z.string().nullable(),
  notes: z.string().nullable(),
  anchor: zAnchor,
  reconstructionId: zId().nullable(),
  status: z.enum(['planned', 'applied']),
  appliedRecordId: zId().nullable(),
  sessionId: zId(),
  createdAt: zIso(),
});

type Row = typeof facePlannedPoints.$inferSelect;

async function pointOut(ctx: Pick<ActionContext, 'services'>, r: Row, plannerNames: Map<string, string>, forIos: boolean): Promise<z.input<typeof zPlannedPoint>> {
  const c = (await openJson<Content>(ctx.services.crypto, 'face_planned_points', 'content', r.id, r.contentCt))!;
  return {
    id: r.id,
    label: r.label,
    regionId: r.regionId,
    side: r.side,
    productKind: forIos && !IOS_KINDS.has(r.productKind) ? 'other' : r.productKind,
    productId: r.productId,
    productName: c.productName,
    quantity: c.quantity,
    depth: c.depth,
    technique: c.technique,
    sites: c.sites,
    targetMuscleId: c.targetMuscleId,
    plannedBy: r.plannedBy ? (plannerNames.get(r.plannedBy) ?? null) : null,
    lotId: r.lotId,
    lotCode: c.lotCode,
    notes: c.notes,
    anchor: r.anchor,
    reconstructionId: r.reconstructionId,
    status: r.status,
    appliedRecordId: r.appliedRecordId,
    sessionId: r.sessionId,
    createdAt: iso(r.createdAt),
  };
}

async function plannerNames(tx: Tx, rows: Row[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.plannedBy).filter((x): x is string => !!x))];
  if (ids.length === 0) return new Map();
  const r = await tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, ids));
  return new Map(r.map((u) => [u.id, u.name]));
}

/** The session, in the caller's organisation, and access to its patient. */
async function sessionFor(ctx: ActionContext, sessionId: string, permission: string) {
  const [s] = await ctx.tx
    .select()
    .from(treatmentSessions)
    .where(and(eq(treatmentSessions.id, sessionId), eq(treatmentSessions.organizationId, ctx.tenant.orgId as string), isNull(treatmentSessions.deletedAt)));
  if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
  const patient = await patientFor(ctx, s.patientId, permission);
  return { session: s, patient };
}

/** ARKit-space sites of an anchor on the given head (empty when the head or its glabella is unavailable). */
export async function arkitSites(services: Services, tx: Tx, reconstructionId: string | null | undefined, anchor: z.infer<typeof zAnchor>): Promise<number[][]> {
  if (!reconstructionId) return [];
  const files = await tx
    .select()
    .from(faceResultFiles)
    .where(and(eq(faceResultFiles.reconstructionId, reconstructionId), isNull(faceResultFiles.deletedAt), inArray(faceResultFiles.name, ['head.glb', 'landmarks.json'])));
  const head = files.find((f) => f.name === 'head.glb');
  const lm = files.find((f) => f.name === 'landmarks.json');
  if (!head || !lm) return [];
  const storage = storageOf(services);
  const { mesh } = await readHeadGlb(await storage.read(head.storageRef));
  if (!isValidAnchor(anchor, mesh.vertexCount)) throw new AppError('validation_failed', { details: { fields: { anchor: 'invalid' } } });
  const point = anchorPoint(mesh, anchor);
  const landmarks = JSON.parse(new TextDecoder().decode(await storage.read(lm.storageRef))) as { named?: Record<string, number[]> };
  const g = landmarks.named?.glabella;
  if (!point || !g || g.length < 3) return [];
  return [[0, 1, 2].map((i) => Math.round((point.position[i]! - g[i]! + ARKIT_GLABELLA[i]!) * 1e6) / 1e6)];
}

async function validateCatalog(ctx: ActionContext, input: { productId?: string | null; lotId?: string | null; productKind: string }, clinicId: string) {
  let productName: string | null = null;
  if (input.productId) {
    const [p] = await ctx.tx.select().from(products).where(and(eq(products.id, input.productId), eq(products.organizationId, ctx.tenant.orgId as string), isNull(products.deletedAt)));
    if (!p) throw new AppError('not_found', { details: { resource: 'product' } });
    if (p.kind !== input.productKind) throw new AppError('validation_failed', { details: { fields: { productKind: 'product_mismatch' } } });
    productName = p.name;
  }
  let lotCode: string | null = null;
  if (input.lotId) {
    const [l] = await ctx.tx.select().from(stockLots).where(and(eq(stockLots.id, input.lotId), eq(stockLots.clinicId, clinicId), isNull(stockLots.deletedAt)));
    if (!l) throw new AppError('not_found', { details: { resource: 'lot' } });
    if (input.productId && l.productId !== input.productId) throw new AppError('validation_failed', { details: { fields: { lotId: 'product_mismatch' } } });
    lotCode = l.code;
  }
  return { productName, lotCode };
}

async function reconOfPatient(ctx: ActionContext, reconstructionId: string | null | undefined, patientId: string) {
  if (!reconstructionId) return null;
  const [r] = await ctx.tx.select().from(faceReconstructions).where(eq(faceReconstructions.id, reconstructionId));
  // A point may be placed on the patient's own head or on a built-in reference head.
  if (!r || r.deletedAt || r.state !== 'succeeded' || (r.organizationId !== null && r.patientId !== patientId)) throw new AppError('not_found', { details: { resource: 'reconstruction' } });
  return r;
}

const editable = (status: string) => status === 'scheduled' || status === 'in_progress';

// ── Read (the iPhone mirror calls exactly this) ────────────────────────────────────────────────
export const listPlannedPoints = defineAction({
  ...unit,
  id: 'treatment_plans.points.list',
  method: 'GET',
  path: '/sessions/{sessionId}/planned-points',
  summary: S('Pontos planejados da sessão (Smart Face Map)', 'Planned points of the session (Smart Face Map)', 'Puntos planificados de la sesión (Smart Face Map)'),
  permission: 'face3d.map.read',
  scope: ownTarget,
  audit: 'read',
  ai: 'read',
  input: z.object({ sessionId: zId(), client: z.enum(['ios', 'web']).default('ios') }),
  output: z.array(zPlannedPoint),
  handler: async (ctx, input) => {
    const { session } = await sessionFor(ctx, input.sessionId, 'face3d.map.read');
    const rows = await ctx.tx
      .select()
      .from(facePlannedPoints)
      .where(and(eq(facePlannedPoints.sessionId, session.id), isNull(facePlannedPoints.deletedAt)))
      .orderBy(asc(facePlannedPoints.position), asc(facePlannedPoints.id));
    const names = await plannerNames(ctx.tx, rows);
    return Promise.all(rows.map((r) => pointOut(ctx, r, names, input.client === 'ios')));
  },
});

// ── Plan ───────────────────────────────────────────────────────────────────────────────────────
export const createPlannedPoint = defineAction({
  ...unit,
  id: 'treatment_plans.points.create',
  method: 'POST',
  path: '/sessions/{sessionId}/planned-points',
  summary: S('Planejar um ponto no rosto 3D', 'Plan a point on the 3D face', 'Planificar un punto en el rostro 3D'),
  permission: 'face3d.map.manage',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ sessionId: zId(), ...zPointFields }),
  output: zPlannedPoint,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const { session, patient } = await sessionFor(ctx, input.sessionId, 'face3d.map.manage');
    if (!editable(session.status)) throw new AppError('invalid_state', { details: { session: session.status } });
    const recon = await reconOfPatient(ctx, input.reconstructionId, patient.id);
    const catalog = await validateCatalog(ctx, input, session.clinicId);
    // Next label of this family in the session (labels are never reused while a point exists).
    const prefix = LABEL_PREFIX[input.productKind];
    const used = await ctx.tx.execute<{ n: number; pos: number }>(sql`
      select coalesce(max(substring(label from 2)::int), 0) as n, coalesce(max(position), -1) as pos
      from face_planned_points where session_id = ${session.id} and deleted_at is null and left(label, 1) = ${prefix}`);
    const total = await ctx.tx.execute<{ pos: number }>(sql`select coalesce(max(position), -1) as pos from face_planned_points where session_id = ${session.id}`);
    const id = newId();
    const content: Content = {
      productName: input.productName ?? catalog.productName,
      quantity: input.quantity,
      depth: input.depth ?? null,
      technique: input.technique ?? null,
      lotCode: catalog.lotCode,
      notes: input.notes ?? null,
      targetMuscleId: input.targetMuscleId ?? null,
      sites: await arkitSites(ctx.services, ctx.tx, recon?.id, input.anchor),
    };
    const [row] = await ctx.tx
      .insert(facePlannedPoints)
      .values({
        id,
        organizationId: session.organizationId,
        clinicId: session.clinicId,
        patientId: patient.id,
        sessionId: session.id,
        reconstructionId: recon?.id ?? null,
        label: `${prefix}${Number(used.rows[0]?.n ?? 0) + 1}`,
        regionId: input.regionId,
        side: input.side,
        productKind: input.productKind,
        productId: input.productId ?? null,
        lotId: input.lotId ?? null,
        anchor: input.anchor,
        contentCt: sealJson(ctx.services.crypto, 'face_planned_points', 'content', id, content),
        plannedBy: actor.userId,
        position: Number(total.rows[0]?.pos ?? -1) + 1,
      })
      .returning();
    await ctx.audit({ action: 'treatment_plans.points.create', targetType: 'face_planned_point', targetId: id, after: { sessionId: session.id, label: row!.label, regionId: input.regionId, productKind: input.productKind } });
    return pointOut(ctx, row!, await plannerNames(ctx.tx, [row!]), false);
  },
});

async function loadPoint(ctx: ActionContext, pointId: string) {
  const [p] = await ctx.tx.select().from(facePlannedPoints).where(and(eq(facePlannedPoints.id, pointId), eq(facePlannedPoints.organizationId, ctx.tenant.orgId as string), isNull(facePlannedPoints.deletedAt)));
  if (!p) throw new AppError('not_found', { details: { resource: 'planned_point' } });
  return p;
}

export const updatePlannedPoint = defineAction({
  ...unit,
  id: 'treatment_plans.points.update',
  method: 'PATCH',
  path: '/planned-points/{pointId}',
  summary: S('Alterar um ponto planejado', 'Change a planned point', 'Modificar un punto planificado'),
  permission: 'face3d.map.manage',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ pointId: zId(), ...Object.fromEntries(Object.entries(zPointFields).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof zPointFields]: z.ZodOptional<(typeof zPointFields)[K]> } }),
  output: zPlannedPoint,
  handler: async (ctx, input) => {
    const p = await loadPoint(ctx, input.pointId);
    const { session, patient } = await sessionFor(ctx, p.sessionId, 'face3d.map.manage');
    if (p.status === 'applied') throw new AppError('invalid_state', { details: { point: 'applied' } });
    if (!editable(session.status)) throw new AppError('invalid_state', { details: { session: session.status } });
    const before = (await openJson<Content>(ctx.services.crypto, 'face_planned_points', 'content', p.id, p.contentCt))!;
    const productKind = input.productKind ?? p.productKind;
    const productId = input.productId === undefined ? p.productId : input.productId;
    const lotId = input.lotId === undefined ? p.lotId : input.lotId;
    const catalog = await validateCatalog(ctx, { productId, lotId, productKind }, session.clinicId);
    const reconstructionId = input.reconstructionId === undefined ? p.reconstructionId : input.reconstructionId;
    const recon = await reconOfPatient(ctx, reconstructionId, patient.id);
    const anchor = input.anchor ?? p.anchor;
    const content: Content = {
      productName: input.productName !== undefined ? (input.productName ?? catalog.productName) : productId !== p.productId ? catalog.productName : before.productName,
      quantity: input.quantity ?? before.quantity,
      depth: input.depth !== undefined ? (input.depth ?? null) : before.depth,
      technique: input.technique !== undefined ? (input.technique ?? null) : before.technique,
      lotCode: lotId ? catalog.lotCode : null,
      notes: input.notes !== undefined ? (input.notes ?? null) : before.notes,
      targetMuscleId: input.targetMuscleId !== undefined ? (input.targetMuscleId ?? null) : before.targetMuscleId,
      sites: input.anchor || input.reconstructionId !== undefined ? await arkitSites(ctx.services, ctx.tx, recon?.id, anchor) : before.sites,
    };
    // A change of family takes the next label of the new family.
    let label = p.label;
    if (productKind !== p.productKind) {
      const prefix = LABEL_PREFIX[productKind as keyof typeof LABEL_PREFIX];
      const used = await ctx.tx.execute<{ n: number }>(sql`select coalesce(max(substring(label from 2)::int), 0) as n from face_planned_points where session_id = ${session.id} and deleted_at is null and left(label, 1) = ${prefix}`);
      label = `${prefix}${Number(used.rows[0]?.n ?? 0) + 1}`;
    }
    const [row] = await ctx.tx
      .update(facePlannedPoints)
      .set({
        label,
        regionId: input.regionId ?? p.regionId,
        side: input.side ?? p.side,
        productKind,
        productId,
        lotId,
        anchor,
        reconstructionId: recon?.id ?? null,
        contentCt: sealJson(ctx.services.crypto, 'face_planned_points', 'content', p.id, content),
      })
      .where(eq(facePlannedPoints.id, p.id))
      .returning();
    await ctx.audit({ action: 'treatment_plans.points.update', targetType: 'face_planned_point', targetId: p.id, before: { label: p.label, regionId: p.regionId, productKind: p.productKind }, after: { label, regionId: row!.regionId, productKind } });
    return pointOut(ctx, row!, await plannerNames(ctx.tx, [row!]), false);
  },
});

export const removePlannedPoint = defineAction({
  ...unit,
  id: 'treatment_plans.points.remove',
  method: 'POST',
  path: '/planned-points/{pointId}/remove',
  summary: S('Remover um ponto planejado (restaurável)', 'Remove a planned point (restorable)', 'Quitar un punto planificado (restaurable)'),
  permission: 'face3d.map.manage',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ pointId: zId(), reason: zReason() }),
  output: z.object({ ok: z.literal(true) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPoint(ctx, input.pointId);
    await sessionFor(ctx, p.sessionId, 'face3d.map.manage');
    if (p.status === 'applied') throw new AppError('invalid_state', { details: { point: 'applied' } });
    await ctx.tx.update(facePlannedPoints).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason }).where(eq(facePlannedPoints.id, p.id));
    await ctx.audit({ action: 'treatment_plans.points.remove', targetType: 'face_planned_point', targetId: p.id, reason: input.reason, before: { label: p.label } });
    return { ok: true as const };
  },
});

export const restorePlannedPoint = defineAction({
  ...unit,
  id: 'treatment_plans.points.restore',
  method: 'POST',
  path: '/planned-points/{pointId}/restore',
  summary: S('Restaurar um ponto planejado removido', 'Restore a removed planned point', 'Restaurar un punto planificado quitado'),
  permission: 'face3d.map.manage',
  scope: ownTarget,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ pointId: zId() }),
  output: zPlannedPoint,
  handler: async (ctx, input) => {
    const [p] = await ctx.tx
      .select()
      .from(facePlannedPoints)
      .where(and(eq(facePlannedPoints.id, input.pointId), eq(facePlannedPoints.organizationId, ctx.tenant.orgId as string)));
    if (!p) throw new AppError('not_found', { details: { resource: 'planned_point' } });
    if (!p.deletedAt) throw new AppError('invalid_state', { details: { point: 'not_removed' } });
    await sessionFor(ctx, p.sessionId, 'face3d.map.manage');
    const [restored] = await ctx.tx.update(facePlannedPoints).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(facePlannedPoints.id, p.id)).returning();
    await ctx.audit({ action: 'treatment_plans.points.restore', targetType: 'face_planned_point', targetId: p.id, before: { deletionReason: p.deletionReason } });
    return pointOut(ctx, restored!, await plannerNames(ctx.tx, [restored!]), false);
  },
});

// ── From plan to record: a draft the professional reviews and saves through records.create ────────
export const plannedPointsRecordDraft = defineAction({
  ...unit,
  id: 'treatment_plans.points.record_draft',
  method: 'GET',
  path: '/sessions/{sessionId}/planned-points/record-draft',
  summary: S('Rascunho do prontuário a partir dos pontos planejados', 'Record draft from the planned points', 'Borrador de la historia a partir de los puntos planificados'),
  permission: 'face3d.map.read',
  scope: ownTarget,
  audit: 'none',
  ai: 'read',
  input: z.object({ sessionId: zId() }),
  output: z.object({
    sessionId: zId(),
    patientId: zId(),
    applications: z.array(
      z.object({
        id: zId(),
        productKind: z.string(),
        productName: z.string().nullable(),
        region: z.object({ id: z.string(), side: z.enum(['left', 'right', 'bilateral', 'midline']) }),
        quantity: zQuantity,
        lot: z.object({ code: z.string(), productId: zId().nullable(), productName: z.string().nullable(), productKind: z.string() }).nullable(),
        depth: z.string().nullable(),
        technique: z.string().nullable(),
      }),
    ),
  }),
  handler: async (ctx, input) => {
    const { session, patient } = await sessionFor(ctx, input.sessionId, 'face3d.map.read');
    const rows = await ctx.tx
      .select()
      .from(facePlannedPoints)
      .where(and(eq(facePlannedPoints.sessionId, session.id), eq(facePlannedPoints.status, 'planned'), isNull(facePlannedPoints.deletedAt)))
      .orderBy(asc(facePlannedPoints.position));
    const applications = await Promise.all(
      rows.map(async (r) => {
        const c = (await openJson<Content>(ctx.services.crypto, 'face_planned_points', 'content', r.id, r.contentCt))!;
        return {
          id: r.id,
          productKind: r.productKind,
          productName: c.productName,
          region: { id: r.regionId, side: r.side },
          quantity: c.quantity,
          lot: c.lotCode ? { code: c.lotCode, productId: r.productId, productName: c.productName, productKind: r.productKind } : null,
          depth: c.depth,
          technique: c.technique,
        };
      }),
    );
    return { sessionId: session.id, patientId: patient.id, applications };
  },
});

/**
 * When a record of the session is saved, the planned points it applied (same region, side and product family)
 * become applied, and each application keeps a link to its planned point.
 */
onRecordCreated(async (ctx, record) => {
  if (!record.sessionId) return;
  const points = await ctx.tx
    .select()
    .from(facePlannedPoints)
    .where(and(eq(facePlannedPoints.sessionId, record.sessionId), eq(facePlannedPoints.status, 'planned'), isNull(facePlannedPoints.deletedAt)))
    .orderBy(asc(facePlannedPoints.position));
  if (points.length === 0) return;
  const apps = await ctx.tx
    .select()
    .from(recordApplications)
    .where(and(eq(recordApplications.recordId, record.id), isNull(recordApplications.deletedAt)))
    .orderBy(asc(recordApplications.position));
  const taken = new Set<string>();
  for (const a of apps) {
    const p = points.find((x) => !taken.has(x.id) && x.regionId === a.regionId && x.side === a.side && x.productKind === a.productKind);
    if (!p) continue;
    taken.add(p.id);
    await ctx.tx.update(recordApplications).set({ plannedPointId: p.id }).where(eq(recordApplications.id, a.id));
    await ctx.tx.update(facePlannedPoints).set({ status: 'applied', appliedRecordId: record.id }).where(eq(facePlannedPoints.id, p.id));
  }
});

export const face3dMapActions = [listPlannedPoints, createPlannedPoint, updatePlannedPoint, removePlannedPoint, restorePlannedPoint, plannedPointsRecordDraft];
