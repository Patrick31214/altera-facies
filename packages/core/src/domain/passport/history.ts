import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinicalRecords, clinics, organizations, patientAlerts, patientPhotos, type patients, portalPhotoShares, products, recordApplications, stockLots, storedObjects, treatmentSessions, users } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { localizedText, type Locale } from '../../i18n/index';
import { signFileUrl } from '../../platform/signed-urls';
import { openJson, openText } from '../clinical/crypto';
import { iso, zId, zIso } from '../shared';
import { REGIONS } from '../voice/regions';
import type { PassportSectionKey } from './policy';

/**
 * The Beauty Passport (screens 4 and 11): a read-only view computed from the clinical record on
 * every read — the completed sessions and signed records, what was applied where, with product,
 * brand, lot and expiry (hyaluronidase included), the alerts a future injector must know, and
 * the photos the clinic already shows the patient. Nothing is copied: a correction in the record
 * shows up at once. A fixed number of queries per Passport (no N+1).
 */
type PatientRow = typeof patients.$inferSelect;
type Ctx = Pick<ActionContext, 'tx' | 'services'>;

/** At most this many sessions are listed (decades of history for one patient). */
const MAX_SESSIONS = 500;

const zKind = z.enum(['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'skinbooster', 'anesthetic', 'other']);
const zUnit = z.enum(['U', 'ml', 'vial']);
const zSide = z.enum(['left', 'right', 'bilateral', 'midline']);

const zApplied = z.object({
  productKind: zKind,
  productName: z.string().nullable(),
  brand: z.string().nullable(),
  lotCode: z.string().nullable(),
  expiresOn: z.string().nullable(),
  quantity: z.number(),
  unit: zUnit,
  regionId: z.string(),
  regionLabel: z.string(),
  side: zSide,
  depth: z.string().nullable(),
  technique: z.string().nullable(),
});

export const zPassport = z.object({
  generatedAt: zIso(),
  sections: z.array(z.enum(['procedures', 'products', 'alerts', 'photos'])),
  patient: z.object({ displayName: z.string(), passportCode: z.string() }),
  organization: z.object({ name: z.string() }),
  summary: z.object({ sessions: z.number().int(), lastSessionAt: zIso().nullable(), nextReturnOn: z.string().nullable(), lots: z.number().int() }),
  /** Sessions, newest first (null when the procedures were not shared). */
  entries: z
    .array(
      z.object({
        id: zId(),
        sessionNumber: z.number().int().nullable(),
        date: zIso(),
        clinicName: z.string(),
        professionalName: z.string().nullable(),
        procedure: z.string().nullable(),
        signed: z.boolean(),
        areas: z.array(z.object({ regionId: z.string(), label: z.string(), side: zSide })),
        /** What was applied (empty when products and lots were not shared). */
        applications: z.array(zApplied),
      }),
    )
    .nullable(),
  /** Every product and lot ever applied, most recent first (null when not shared). */
  products: z
    .array(
      z.object({
        productKind: zKind,
        productName: z.string().nullable(),
        brand: z.string().nullable(),
        lotCode: z.string().nullable(),
        expiresOn: z.string().nullable(),
        lastUsedAt: zIso(),
        uses: z.number().int(),
        total: z.object({ value: z.number(), unit: zUnit }),
      }),
    )
    .nullable(),
  alerts: z
    .array(z.object({ kind: z.enum(['allergy', 'contraindication', 'condition', 'medication']), severity: z.enum(['low', 'moderate', 'high', 'critical']), description: z.string() }))
    .nullable(),
  photos: z
    .array(z.object({ id: zId(), takenAt: zIso(), angle: z.string(), url: z.string(), thumbnailUrl: z.string().nullable(), width: z.number().int().nullable(), height: z.number().int().nullable() }))
    .nullable(),
});
export type Passport = z.input<typeof zPassport>;

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .filter((c) => /\p{L}/u.test(c))
    .slice(0, 2)
    .join('');

/** "AF-0042-HD": the record number and initials (screen 4's card); never a document number. */
export const passportCode = (recordNumber: number, name: string) => `AF-${String(recordNumber).padStart(4, '0')}${initials(name) ? `-${initials(name)}` : ''}`;

const regionLabel = (id: string, locale: Locale) => {
  const r = REGIONS.find((x) => x.id === id);
  return r ? localizedText(r.label, locale) : id.replace(/_/g, ' ');
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export async function patientName(ctx: Ctx, p: PatientRow): Promise<string> {
  const profile = await openJson<{ socialName?: string | null }>(ctx.services.crypto, 'patients', 'profile', p.id, p.profileCiphertext);
  return profile?.socialName || (await openText(ctx.services.crypto, 'patients', 'full_name', p.id, p.fullNameCiphertext));
}

export async function buildPassport(ctx: Ctx, p: PatientRow, sections: readonly PassportSectionKey[], locale: Locale): Promise<Passport> {
  const has = (s: PassportSectionKey) => sections.includes(s);
  const now = ctx.services.now();
  // Sessions that happened: completed, or with a signed record.
  const sessionRows = await ctx.tx
    .select()
    .from(treatmentSessions)
    .where(
      and(
        eq(treatmentSessions.patientId, p.id),
        isNull(treatmentSessions.deletedAt),
        or(
          eq(treatmentSessions.status, 'completed'),
          sql`exists (select 1 from clinical_records r where r.session_id = ${treatmentSessions.id} and r.status = 'signed' and r.deleted_at is null)`,
        ),
      ),
    )
    .orderBy(desc(treatmentSessions.startsAt), desc(treatmentSessions.id))
    .limit(MAX_SESSIONS);
  const sessionIds = sessionRows.map((s) => s.id);
  // Records of those sessions, plus signed records written without a session.
  const recordRows = await ctx.tx
    .select()
    .from(clinicalRecords)
    .where(
      and(
        eq(clinicalRecords.patientId, p.id),
        isNull(clinicalRecords.deletedAt),
        sessionIds.length
          ? or(inArray(clinicalRecords.sessionId, sessionIds), and(isNull(clinicalRecords.sessionId), eq(clinicalRecords.status, 'signed')))
          : and(isNull(clinicalRecords.sessionId), eq(clinicalRecords.status, 'signed')),
      ),
    )
    .orderBy(desc(clinicalRecords.createdAt))
    .limit(MAX_SESSIONS * 2);
  const recordIds = recordRows.map((r) => r.id);
  const apps = recordIds.length
    ? await ctx.tx
        .select({ a: recordApplications, brand: products.manufacturer, catalogName: products.name, expiresOn: stockLots.expiresOn, lotCodePrinted: stockLots.code })
        .from(recordApplications)
        .leftJoin(products, eq(products.id, recordApplications.productId))
        .leftJoin(stockLots, eq(stockLots.id, recordApplications.lotId))
        .where(and(inArray(recordApplications.recordId, recordIds), isNull(recordApplications.deletedAt)))
        .orderBy(recordApplications.recordId, recordApplications.position)
    : [];
  const peopleIds = [...new Set([...sessionRows.map((s) => s.professionalId), ...recordRows.map((r) => r.professionalId)].filter((x): x is string => !!x))];
  const clinicIds = [...new Set([...sessionRows.map((s) => s.clinicId), ...recordRows.map((r) => r.clinicId)])];
  const [people, clinicRows, [org]] = await Promise.all([
    peopleIds.length ? ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, peopleIds)) : Promise.resolve([]),
    clinicIds.length ? ctx.tx.select({ id: clinics.id, name: clinics.name }).from(clinics).where(inArray(clinics.id, clinicIds)) : Promise.resolve([]),
    ctx.tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, p.organizationId)),
  ]);
  const personName = (id: string | null) => people.find((x) => x.id === id)?.name ?? null;
  const clinicName = (id: string) => clinicRows.find((x) => x.id === id)?.name ?? '';

  const applied = (recordId: string) =>
    apps
      .filter((x) => x.a.recordId === recordId)
      .map((x) => ({
        productKind: x.a.productKind,
        productName: x.a.productName ?? x.catalogName ?? null,
        brand: x.brand ?? null,
        lotCode: x.lotCodePrinted ?? x.a.lotCode ?? null,
        expiresOn: x.expiresOn ?? null,
        quantity: Number(x.a.quantity),
        unit: x.a.unit,
        regionId: x.a.regionId,
        regionLabel: regionLabel(x.a.regionId, locale),
        side: x.a.side,
        depth: x.a.depth,
        technique: x.a.technique,
      }));
  const areasOf = (list: ReturnType<typeof applied>) => {
    const seen = new Map<string, { regionId: string; label: string; side: z.infer<typeof zSide> }>();
    for (const a of list) if (!seen.has(`${a.regionId}:${a.side}`)) seen.set(`${a.regionId}:${a.side}`, { regionId: a.regionId, label: a.regionLabel, side: a.side });
    return [...seen.values()];
  };

  type Entry = NonNullable<Passport['entries']>[number] & { at: Date };
  const entries: Entry[] = sessionRows.map((s) => {
    const recs = recordRows.filter((r) => r.sessionId === s.id);
    const list = recs.flatMap((r) => applied(r.id));
    return {
      id: s.id,
      at: s.completedAt ?? s.startsAt,
      sessionNumber: s.number,
      date: iso(s.completedAt ?? s.startsAt),
      clinicName: clinicName(s.clinicId),
      professionalName: personName(s.professionalId ?? recs[0]?.professionalId ?? null),
      procedure: s.procedureSummary,
      signed: recs.length > 0 && recs.every((r) => r.status === 'signed'),
      areas: areasOf(list),
      applications: has('products') ? list : [],
    };
  });
  for (const r of recordRows.filter((x) => !x.sessionId)) {
    const list = applied(r.id);
    entries.push({
      id: r.id,
      at: r.signedAt ?? r.createdAt,
      sessionNumber: null,
      date: iso(r.signedAt ?? r.createdAt),
      clinicName: clinicName(r.clinicId),
      professionalName: personName(r.professionalId),
      procedure: null,
      signed: true,
      areas: areasOf(list),
      applications: has('products') ? list : [],
    });
  }
  entries.sort((a, b) => b.at.getTime() - a.at.getTime());

  // Products and lots: one line per product + lot, with the last use and the total applied.
  const byLot = new Map<string, NonNullable<Passport['products']>[number] & { at: Date }>();
  for (const e of entries) {
    for (const a of e.applications) {
      const key = `${a.productKind}|${a.productName ?? ''}|${a.lotCode ?? ''}|${a.unit}`;
      const cur = byLot.get(key);
      if (cur) {
        cur.uses += 1;
        cur.total = { value: round3(cur.total.value + a.quantity), unit: a.unit };
      } else {
        byLot.set(key, { productKind: a.productKind, productName: a.productName, brand: a.brand, lotCode: a.lotCode, expiresOn: a.expiresOn, lastUsedAt: e.date, at: e.at, uses: 1, total: { value: round3(a.quantity), unit: a.unit } });
      }
    }
  }
  const lots = new Set(apps.map((x) => x.lotCodePrinted ?? x.a.lotCode).filter(Boolean)).size;
  const nextReturn = recordRows
    .map((r) => r.returnOn)
    .filter((d): d is string => !!d && d >= iso(now).slice(0, 10))
    .sort()[0];

  const [alerts, photos] = await Promise.all([has('alerts') ? alertsOf(ctx, p.id) : Promise.resolve(null), has('photos') ? sharedPhotos(ctx, p.id) : Promise.resolve(null)]);
  const name = await patientName(ctx, p);
  return {
    generatedAt: iso(now),
    sections: [...sections],
    patient: { displayName: name, passportCode: passportCode(p.recordNumber, name) },
    organization: { name: org?.name ?? '' },
    summary: { sessions: entries.length, lastSessionAt: entries[0]?.date ?? null, nextReturnOn: nextReturn ?? null, lots },
    entries: has('procedures') ? entries.map(({ at: _at, ...e }) => e) : null,
    products: has('products') ? [...byLot.values()].map(({ at: _at, ...x }) => x) : null,
    alerts,
    photos,
  };
}

async function alertsOf(ctx: Ctx, patientId: string) {
  const rows = await ctx.tx
    .select()
    .from(patientAlerts)
    .where(and(eq(patientAlerts.patientId, patientId), eq(patientAlerts.active, true), isNull(patientAlerts.deletedAt)))
    .orderBy(desc(patientAlerts.createdAt))
    .limit(100);
  const rank = { critical: 0, high: 1, moderate: 2, low: 3 } as const;
  const out = await Promise.all(rows.map(async (a) => ({ kind: a.kind, severity: a.severity, description: await openText(ctx.services.crypto, 'patient_alerts', 'description', a.id, a.descriptionCiphertext) })));
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/** Only the standardized photos the clinic already shows the patient in the portal. */
async function sharedPhotos(ctx: Ctx, patientId: string) {
  const rows = await ctx.tx
    .select({ photo: patientPhotos, object: storedObjects })
    .from(portalPhotoShares)
    .innerJoin(patientPhotos, eq(patientPhotos.id, portalPhotoShares.photoId))
    .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
    .where(
      and(
        eq(portalPhotoShares.patientId, patientId),
        isNull(portalPhotoShares.deletedAt),
        isNull(patientPhotos.deletedAt),
        eq(patientPhotos.patientId, patientId),
        eq(patientPhotos.kind, 'standardized'),
        eq(storedObjects.status, 'available'),
      ),
    )
    .orderBy(desc(patientPhotos.takenAt), desc(patientPhotos.id))
    .limit(60);
  const now = ctx.services.now();
  const key = ctx.services.config.secretKey;
  return rows.map((r) => {
    const has = (v: string) => r.object.derivatives.some((d) => d.variant === v);
    const large = has('w1280.avif') ? 'w1280.avif' : has('w1280.webp') ? 'w1280.webp' : 'original';
    const thumb = has('w320.avif') ? 'w320.avif' : has('w320.webp') ? 'w320.webp' : null;
    return {
      id: r.photo.id,
      takenAt: iso(r.photo.takenAt),
      angle: r.photo.angle,
      url: signFileUrl(key, r.object.id, large, now).url,
      thumbnailUrl: thumb ? signFileUrl(key, r.object.id, thumb, now).url : null,
      width: r.object.width,
      height: r.object.height,
    };
  });
}

