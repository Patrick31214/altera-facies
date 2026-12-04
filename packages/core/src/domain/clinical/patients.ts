import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  encodeCursor,
  newId,
  organizations,
  patientAlerts,
  patientConsents,
  patientContacts,
  patientCounters,
  patientDocuments,
  patients,
  patientSearchTerms,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { L, type LocalizedText } from '../../i18n/index';
import { checkAddress, formatPhoneFor, zAddressInput } from '../../countries/index';
import { registerClinicalFileHooks } from '../../platform/file-kinds';
import {
  S,
  iso,
  isoOrNull,
  okOutput,
  pageLimit,
  partialShape,
  readCursor,
  requireActor,
  zId,
  zIso,
  zPageInput,
  zReason,
  OK,
} from '../shared';
import {
  fold,
  hintOf,
  nameTerms,
  newSubjectRef,
  openJson,
  openText,
  queryTerms,
  sealJson,
  sealText,
} from './crypto';
import {
  documentTypeOf,
  formatDocument,
  normalizeContact,
  normalizeDocument,
  patientDocumentTypes,
} from './identity';
import {
  age,
  assertPatientAccess,
  canOn,
  loadPatient,
  orgOf,
  ownPatientSql,
  ownScope,
  unitScope,
  wide,
} from './shared';

/**
 * Patients (hand-off "clinical"). Names, birth dates, contacts, documents and the profile are
 * encrypted per field; search uses blind-index prefix terms; contacts and documents are matched
 * exactly through blind indexes. Reading a patient's full record is audited (LGPD).
 */
const TAGS = ['patients'];

// ── Consent purposes (versioned texts live in the consent templates) ─────────────────────
export interface ConsentPurpose {
  readonly key: string;
  readonly label: LocalizedText;
}
const PURPOSES = new Map<string, ConsentPurpose>();
export function defineConsentPurpose(p: ConsentPurpose): ConsentPurpose {
  if (PURPOSES.has(p.key)) throw new Error(`consent purpose ${p.key} defined twice`);
  PURPOSES.set(p.key, p);
  return p;
}
export const consentPurposes = () => [...PURPOSES.values()];
for (const [key, pt, en, es] of [
  [
    'treatment',
    'Tratamento e registro em prontuário',
    'Treatment and clinical record',
    'Tratamiento y registro en historia clínica',
  ],
  [
    'data_processing',
    'Tratamento de dados pessoais de saúde (LGPD)',
    'Processing of personal health data (LGPD)',
    'Tratamiento de datos personales de salud (LGPD)',
  ],
  [
    'photo_capture',
    'Fotografias clínicas padronizadas',
    'Standardized clinical photographs',
    'Fotografías clínicas estandarizadas',
  ],
  [
    'face_capture',
    'Captura 3D do rosto (TrueDepth ou fotos)',
    '3D face capture (TrueDepth or photos)',
    'Captura 3D del rostro (TrueDepth o fotos)',
  ],
  [
    'explanation_video',
    'Vídeo de explicação com o rosto do paciente',
    'Explanation video showing the patient’s face',
    'Video explicativo con el rostro del paciente',
  ],
  [
    'media_sharing',
    'Envio de fotos e vídeos ao paciente',
    'Sending photos and videos to the patient',
    'Envío de fotos y videos al paciente',
  ],
  [
    'messaging',
    'Mensagens por WhatsApp e e-mail',
    'Messages by WhatsApp and e-mail',
    'Mensajes por WhatsApp y correo',
  ],
  [
    'care_followup',
    'Acompanhamento pós-procedimento (Care AI)',
    'Post-procedure follow-up (Care AI)',
    'Seguimiento posprocedimiento (Care AI)',
  ],
  ['marketing', 'Comunicações de marketing', 'Marketing communications', 'Comunicaciones de marketing'],
  [
    'passport_sharing',
    'Compartilhamento do Beauty Passport',
    'Sharing of the Beauty Passport',
    'Compartir el Beauty Passport',
  ],
] as const) {
  defineConsentPurpose({ key, label: L(pt, en, es) });
}

/** Is there a valid consent for this purpose at `at`? */
export async function hasConsent(
  ctx: Pick<ActionContext, 'tx'>,
  orgId: string,
  patientId: string,
  purpose: string,
  at: Date,
): Promise<boolean> {
  const r = await ctx.tx
    .select({ id: patientConsents.id })
    .from(patientConsents)
    .where(
      and(
        eq(patientConsents.organizationId, orgId),
        eq(patientConsents.patientId, patientId),
        eq(patientConsents.purpose, purpose),
        isNull(patientConsents.deletedAt),
        sql`${patientConsents.grantedAt} <= ${at}`,
        sql`(${patientConsents.revokedAt} is null or ${patientConsents.revokedAt} > ${at})`,
      ),
    )
    .limit(1);
  return r.length > 0;
}

registerClinicalFileHooks({
  patientInTenant: async (tx, orgId, patientId) =>
    (
      await tx
        .select({ id: patients.id })
        .from(patients)
        .where(
          and(eq(patients.id, patientId), eq(patients.organizationId, orgId), isNull(patients.deletedAt)),
        )
    ).length > 0,
  hasConsent: (tx, orgId, patientId, purpose, at) => hasConsent({ tx }, orgId, patientId, purpose, at),
});

// ── Schemas ──────────────────────────────────────────────────────────────────────────
const zDate = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const zCountry = () =>
  z
    .string()
    .regex(/^[A-Za-z]{2}$/)
    .transform((v) => v.toUpperCase());
/** An address in its country's format (validated with the countries hand-off's address rules). */
const zAddress = zAddressInput()
  .extend({ country: zCountry() })
  .transform((a, ctx) => {
    const { country, ...rest } = a;
    const check = checkAddress(country, rest, { partial: true });
    for (const [field, message] of Object.entries(check.errors))
      ctx.addIssue({ code: 'custom', path: [field], message });
    return { ...check.address, country };
  });
const zEmergency = z.object({
  name: z.string().trim().min(1).max(160),
  relation: z.string().trim().max(60).nullish(),
  phone: z.string().trim().max(40),
});
const zProfile = {
  socialName: z.string().trim().max(160).nullish(),
  sex: z.enum(['female', 'male', 'intersex', 'unknown']).nullish(),
  gender: z.string().trim().max(60).nullish(),
  occupation: z.string().trim().max(120).nullish(),
  address: zAddress.nullish(),
  emergencyContact: zEmergency.nullish(),
  notes: z.string().trim().max(4000).nullish(),
};
type Profile = { [K in keyof typeof zProfile]?: z.infer<(typeof zProfile)[K]> };

const zContactIn = z.object({
  kind: z.enum(['phone', 'email']),
  value: z.string().trim().min(3).max(254),
  label: z.string().trim().max(60).nullish(),
  isPrimary: z.boolean().default(false),
  whatsapp: z.boolean().default(false),
});
const zDocumentIn = z.object({
  country: zCountry(),
  type: z.string().regex(/^([a-z]{2}\.)?[a-z][a-z0-9_]*$/),
  value: z.string().trim().min(2).max(40),
});

const zContact = z.object({
  id: zId(),
  kind: z.enum(['phone', 'email']),
  value: z.string().nullable(),
  display: z.string().nullable(),
  hint: z.string().nullable(),
  label: z.string().nullable(),
  isPrimary: z.boolean(),
  whatsapp: z.boolean(),
  verifiedAt: zIso().nullable(),
});
const zDocument = z.object({
  id: zId(),
  country: z.string(),
  type: z.string(),
  value: z.string().nullable(),
  hint: z.string().nullable(),
});
export const zAlert = z.object({
  id: zId(),
  kind: z.enum(['allergy', 'contraindication', 'condition', 'medication']),
  severity: z.enum(['low', 'moderate', 'high', 'critical']),
  description: z.string(),
  blocks: z.array(z.string()),
  source: z.enum(['manual', 'anamnesis', 'portal', 'import']),
  active: z.boolean(),
  createdAt: zIso(),
});
/** The iPhone app's ConsentRecord, plus its id, version and method. */
export const zConsent = z.object({
  id: zId(),
  purpose: z.string(),
  grantedAt: zIso(),
  revokedAt: zIso().nullable(),
  recordedBy: zId().nullable(),
  textVersion: z.string(),
  method: z.enum(['attested', 'signed', 'portal']),
  sessionId: zId().nullable(),
  /** The signed document this consent was given in (documents module). */
  documentId: zId().nullable(),
});

const zPatientListItem = z.object({
  id: zId(),
  recordNumber: z.number().int(),
  displayName: z.string(),
  socialName: z.string().nullable(),
  age: z.number().int().nullable(),
  status: z.enum(['active', 'inactive', 'deceased']),
  primaryClinicId: zId().nullable(),
  lastVisitAt: zIso().nullable(),
  nextVisitAt: zIso().nullable(),
  alertCount: z.number().int(),
  criticalAlert: z.boolean(),
  archived: z.boolean(),
});

export const zPatientDetail = zPatientListItem.extend({
  subjectRef: z.string(),
  fullName: z.string(),
  birthDate: z.string().nullable(),
  sex: z.string().nullable(),
  gender: z.string().nullable(),
  occupation: z.string().nullable(),
  address: zAddress.nullable(),
  emergencyContact: zEmergency.nullable(),
  notes: z.string().nullable(),
  country: z.string(),
  preferredLocale: z.enum(['pt-BR', 'en', 'es']),
  responsibleProfessionalId: zId().nullable(),
  contacts: z.array(zContact),
  documents: z.array(zDocument),
  alerts: z.array(zAlert),
  consents: z.array(zConsent),
  createdAt: zIso(),
});

// ── Helpers ──────────────────────────────────────────────────────────────────────────
/** Phones as people write them in the patient's country (stored in E.164). */
const displayContact = (kind: string, value: string, country: string) =>
  kind === 'phone' ? formatPhoneFor(value, country) : value;
async function decryptName(ctx: ActionContext, p: typeof patients.$inferSelect) {
  return openText(ctx.services.crypto, 'patients', 'full_name', p.id, p.fullNameCiphertext);
}

/** "Helena Duarte" (or the social name when there is one). */
export async function patientDisplayName(
  ctx: ActionContext,
  p: typeof patients.$inferSelect,
): Promise<string> {
  const profile = await openJson<Profile>(
    ctx.services.crypto,
    'patients',
    'profile',
    p.id,
    p.profileCiphertext,
  );
  return profile?.socialName || (await decryptName(ctx, p));
}

async function writeSearchTerms(
  ctx: ActionContext,
  p: { id: string; organizationId: string },
  names: string[],
) {
  await ctx.tx.delete(patientSearchTerms).where(eq(patientSearchTerms.patientId, p.id));
  const terms = new Map<string, Buffer>();
  for (const n of names)
    for (const t of nameTerms(ctx.services.crypto, p.organizationId, n)) terms.set(t.toString('hex'), t);
  if (terms.size)
    await ctx.tx
      .insert(patientSearchTerms)
      .values(
        [...terms.values()].map((term) => ({ patientId: p.id, organizationId: p.organizationId, term })),
      )
      .onConflictDoNothing();
}

async function insertContact(
  ctx: ActionContext,
  patient: typeof patients.$inferSelect,
  c: z.infer<typeof zContactIn>,
) {
  const check = normalizeContact(patient.country, c.kind, c.value);
  if (!check.ok)
    throw new AppError('validation_failed', {
      details: {
        fields: { [`contacts.${c.kind}`]: c.kind === 'phone' ? 'validation.phone' : 'validation.email' },
      },
    });
  if (c.isPrimary) {
    await ctx.tx
      .update(patientContacts)
      .set({ isPrimary: false })
      .where(
        and(
          eq(patientContacts.patientId, patient.id),
          eq(patientContacts.kind, c.kind),
          isNull(patientContacts.deletedAt),
        ),
      );
  }
  const id = newId();
  await ctx.tx.insert(patientContacts).values({
    id,
    patientId: patient.id,
    organizationId: patient.organizationId,
    kind: c.kind,
    valueCiphertext: sealText(ctx.services.crypto, 'patient_contacts', 'value', id, check.normalized),
    valueBidx: ctx.services.crypto.blindIndex(c.kind === 'email' ? 'email' : 'phone', check.normalized),
    hint: hintOf(check.normalized),
    label: c.label ?? null,
    isPrimary: c.isPrimary,
    whatsapp: c.kind === 'phone' && c.whatsapp,
  });
  return id;
}

async function insertDocument(
  ctx: ActionContext,
  patient: typeof patients.$inferSelect,
  d: z.infer<typeof zDocumentIn>,
) {
  const check = normalizeDocument(d.country, d.type, d.value);
  if (!check.ok)
    throw new AppError('validation_failed', {
      details: { fields: { [`documents.${d.type}`]: 'validation.document' } },
    });
  const id = newId();
  const type = documentTypeOf(d.type);
  await ctx.tx.insert(patientDocuments).values({
    id,
    patientId: patient.id,
    organizationId: patient.organizationId,
    country: d.country,
    type,
    valueCiphertext: sealText(ctx.services.crypto, 'patient_documents', 'value', id, check.normalized),
    valueBidx: ctx.services.crypto.blindIndex('document', `${d.country}:${type}:${check.normalized}`),
    hint: hintOf(check.normalized),
  });
  return id;
}

export async function alertsOut(ctx: ActionContext, rows: (typeof patientAlerts.$inferSelect)[]) {
  return Promise.all(
    rows.map(async (a) => ({
      id: a.id,
      kind: a.kind,
      severity: a.severity,
      description: await openText(
        ctx.services.crypto,
        'patient_alerts',
        'description',
        a.id,
        a.descriptionCiphertext,
      ),
      blocks: a.blocks,
      source: a.source,
      active: a.active,
      createdAt: iso(a.createdAt),
    })),
  );
}

export const consentOut = (c: typeof patientConsents.$inferSelect) => ({
  id: c.id,
  purpose: c.purpose,
  grantedAt: iso(c.grantedAt),
  revokedAt: isoOrNull(c.revokedAt),
  recordedBy: c.recordedBy,
  textVersion: c.textVersion,
  method: c.method,
  sessionId: c.sessionId,
  documentId: c.documentId,
});

/** The full patient record as shown to staff (contacts in clear only with patients.contact.read). */
export async function patientDetail(ctx: ActionContext, p: typeof patients.$inferSelect) {
  const crypto = ctx.services.crypto;
  const [contacts, documents, alerts, consents] = await Promise.all([
    ctx.tx
      .select()
      .from(patientContacts)
      .where(and(eq(patientContacts.patientId, p.id), isNull(patientContacts.deletedAt)))
      .orderBy(desc(patientContacts.isPrimary), asc(patientContacts.createdAt)),
    ctx.tx
      .select()
      .from(patientDocuments)
      .where(and(eq(patientDocuments.patientId, p.id), isNull(patientDocuments.deletedAt)))
      .orderBy(asc(patientDocuments.createdAt)),
    ctx.tx
      .select()
      .from(patientAlerts)
      .where(and(eq(patientAlerts.patientId, p.id), isNull(patientAlerts.deletedAt)))
      .orderBy(desc(patientAlerts.active), desc(patientAlerts.createdAt)),
    ctx.tx
      .select()
      .from(patientConsents)
      .where(and(eq(patientConsents.patientId, p.id), isNull(patientConsents.deletedAt)))
      .orderBy(desc(patientConsents.grantedAt)),
  ]);
  const showContacts = canOn(
    ctx,
    'patients.contact.read',
    p.primaryClinicId ?? ctx.tenant.clinicId,
    p.responsibleProfessionalId,
  );
  const showAlerts = canOn(
    ctx,
    'patients.alert.read',
    p.primaryClinicId ?? ctx.tenant.clinicId,
    p.responsibleProfessionalId,
  );
  const showConsents = canOn(
    ctx,
    'patients.consent.read',
    p.primaryClinicId ?? ctx.tenant.clinicId,
    p.responsibleProfessionalId,
  );
  const profile = (await openJson<Profile>(crypto, 'patients', 'profile', p.id, p.profileCiphertext)) ?? {};
  const fullName = await decryptName(ctx, p);
  const birthDate = p.birthDateCiphertext
    ? await openText(crypto, 'patients', 'birth_date', p.id, p.birthDateCiphertext)
    : null;
  const activeAlerts = alerts.filter((a) => a.active);
  return {
    id: p.id,
    recordNumber: p.recordNumber,
    subjectRef: p.subjectRef,
    fullName,
    displayName: profile.socialName || fullName,
    socialName: profile.socialName ?? null,
    birthDate,
    age: age(birthDate, ctx.services.now()),
    sex: profile.sex ?? null,
    gender: profile.gender ?? null,
    occupation: profile.occupation ?? null,
    address: profile.address ?? null,
    emergencyContact: profile.emergencyContact ?? null,
    notes: profile.notes ?? null,
    country: p.country,
    preferredLocale: p.preferredLocale,
    status: p.status,
    primaryClinicId: p.primaryClinicId,
    responsibleProfessionalId: p.responsibleProfessionalId,
    lastVisitAt: isoOrNull(p.lastVisitAt),
    nextVisitAt: isoOrNull(p.nextVisitAt),
    alertCount: activeAlerts.length,
    criticalAlert: activeAlerts.some((a) => a.severity === 'critical' || a.severity === 'high'),
    archived: !!p.deletedAt,
    contacts: await Promise.all(
      contacts.map(async (c) => {
        const value = showContacts
          ? await openText(crypto, 'patient_contacts', 'value', c.id, c.valueCiphertext)
          : null;
        return {
          id: c.id,
          kind: c.kind,
          value,
          display: value === null ? null : displayContact(c.kind, value, p.country),
          hint: c.hint,
          label: c.label,
          isPrimary: c.isPrimary,
          whatsapp: c.whatsapp,
          verifiedAt: isoOrNull(c.verifiedAt),
        };
      }),
    ),
    documents: await Promise.all(
      documents.map(async (d) => ({
        id: d.id,
        country: d.country,
        type: d.type,
        value: showContacts
          ? formatDocument(
              d.type,
              await openText(crypto, 'patient_documents', 'value', d.id, d.valueCiphertext),
            )
          : null,
        hint: d.hint,
      })),
    ),
    alerts: showAlerts ? await alertsOut(ctx, alerts) : [],
    consents: showConsents ? consents.map(consentOut) : [],
    createdAt: iso(p.createdAt),
  };
}

async function nextRecordNumber(ctx: ActionContext, orgId: string): Promise<number> {
  const r = await ctx.tx
    .insert(patientCounters)
    .values({ organizationId: orgId, lastNumber: 1 })
    .onConflictDoUpdate({
      target: patientCounters.organizationId,
      set: { lastNumber: sql`${patientCounters.lastNumber} + 1` },
    })
    .returning({ n: patientCounters.lastNumber });
  return r[0]!.n;
}

// ── Actions ──────────────────────────────────────────────────────────────────────────
const base = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const };

export const createPatient = defineAction({
  ...base,
  id: 'patients.create',
  method: 'POST',
  path: '/patients',
  summary: S('Cadastrar paciente', 'Register a patient', 'Registrar paciente'),
  permission: 'patients.patient.create',
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    fullName: z.string().trim().min(2).max(160),
    birthDate: zDate().nullish(),
    /** Defaults to the organization's country and language. */
    country: zCountry().optional(),
    preferredLocale: z.enum(['pt-BR', 'en', 'es']).optional(),
    primaryClinicId: zId().nullish(),
    responsibleProfessionalId: zId().nullish(),
    source: z.string().trim().max(60).nullish(),
    contacts: z.array(zContactIn).max(10).default([]),
    documents: z.array(zDocumentIn).max(10).default([]),
    ...zProfile,
  }),
  output: zPatientDetail,
  handler: async (ctx, input) => {
    const orgId = orgOf(ctx);
    const [org] = await ctx.tx
      .select({ country: organizations.countryCode, locale: organizations.locale })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    const country = input.country ?? org?.country ?? 'BR';
    const preferredLocale = input.preferredLocale ?? org?.locale ?? 'pt-BR';
    // Duplicate check: the same document or contact already registered in this organization.
    for (const d of input.documents) {
      const check = normalizeDocument(d.country, d.type, d.value);
      if (!check.ok)
        throw new AppError('validation_failed', {
          details: { fields: { [`documents.${d.type}`]: 'validation.document' } },
        });
      const dup = await ctx.tx
        .select({ patientId: patientDocuments.patientId })
        .from(patientDocuments)
        .where(
          and(
            eq(patientDocuments.organizationId, orgId),
            eq(
              patientDocuments.valueBidx,
              ctx.services.crypto.blindIndex(
                'document',
                `${d.country}:${documentTypeOf(d.type)}:${check.normalized}`,
              ),
            ),
            isNull(patientDocuments.deletedAt),
          ),
        )
        .limit(1);
      if (dup[0])
        throw new AppError('already_exists', {
          details: { resource: 'patient', field: `documents.${d.type}`, patientId: dup[0].patientId },
        });
    }
    const id = newId();
    const profile: Profile = {
      socialName: input.socialName,
      sex: input.sex,
      gender: input.gender,
      occupation: input.occupation,
      address: input.address,
      emergencyContact: input.emergencyContact,
      notes: input.notes,
    };
    const [row] = await ctx.tx
      .insert(patients)
      .values({
        id,
        organizationId: orgId,
        primaryClinicId: input.primaryClinicId ?? ctx.tenant.clinicId,
        recordNumber: await nextRecordNumber(ctx, orgId),
        subjectRef: newSubjectRef(),
        fullNameCiphertext: sealText(ctx.services.crypto, 'patients', 'full_name', id, input.fullName),
        profileCiphertext: sealJson(ctx.services.crypto, 'patients', 'profile', id, profile),
        birthDateCiphertext: input.birthDate
          ? sealText(ctx.services.crypto, 'patients', 'birth_date', id, input.birthDate)
          : null,
        birthYear: input.birthDate ? Number(input.birthDate.slice(0, 4)) : null,
        country,
        preferredLocale,
        source: input.source ?? null,
        responsibleProfessionalId: input.responsibleProfessionalId ?? null,
      })
      .returning();
    const p = row!;
    await writeSearchTerms(ctx, p, [input.fullName, ...(input.socialName ? [input.socialName] : [])]);
    for (const c of input.contacts) await insertContact(ctx, p, c);
    for (const d of input.documents) await insertDocument(ctx, p, d);
    await ctx.audit({
      action: 'patients.create',
      targetType: 'patient',
      targetId: id,
      after: {
        recordNumber: p.recordNumber,
        contacts: input.contacts.length,
        documents: input.documents.length,
      },
    });
    return patientDetail(ctx, p);
  },
});

export const listPatients = defineAction({
  ...base,
  id: 'patients.list',
  method: 'GET',
  path: '/patients',
  summary: S('Pacientes', 'Patients', 'Pacientes'),
  permission: 'patients.patient.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    q: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(40).optional(),
    email: z.string().trim().max(254).optional(),
    document: z.string().trim().max(60).optional(),
    documentType: z
      .string()
      .regex(/^([a-z]{2}\.)?[a-z][a-z0-9_]*$/)
      .optional(),
    country: zCountry().optional(),
    archived: z.coerce.boolean().optional(),
  }),
  output: z.object({ items: z.array(zPatientListItem), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = orgOf(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const country = input.country ?? 'BR';
    const conds = [
      eq(patients.organizationId, orgId),
      input.archived ? sql`${patients.deletedAt} is not null` : isNull(patients.deletedAt),
    ];
    if (
      !wide(ctx, 'patients.patient.read', null) &&
      !(ctx.tenant.clinicId && wide(ctx, 'patients.patient.read'))
    )
      conds.push(ownPatientSql(actor.userId));
    if (input.q) {
      const terms = queryTerms(ctx.services.crypto, orgId, input.q);
      if (terms.length === 0) return { items: [], nextCursor: null };
      for (const t of terms)
        conds.push(
          sql`exists (select 1 from patient_search_terms t where t.organization_id = ${orgId} and t.term = ${t} and t.patient_id = ${patients.id})`,
        );
    }
    if (input.phone || input.email) {
      const kind = input.phone ? 'phone' : 'email';
      const check = normalizeContact(country, kind, (input.phone ?? input.email)!);
      if (!check.ok) return { items: [], nextCursor: null };
      conds.push(
        sql`exists (select 1 from patient_contacts c where c.patient_id = ${patients.id} and c.organization_id = ${orgId} and c.kind = ${kind} and c.value_bidx = ${ctx.services.crypto.blindIndex(kind, check.normalized)} and c.deleted_at is null)`,
      );
    }
    if (input.document) {
      const type = documentTypeOf(input.documentType ?? 'br.cpf');
      const check = normalizeDocument(country, type, input.document);
      if (!check.ok) return { items: [], nextCursor: null };
      conds.push(
        sql`exists (select 1 from patient_documents d where d.patient_id = ${patients.id} and d.organization_id = ${orgId} and d.value_bidx = ${ctx.services.crypto.blindIndex('document', `${country}:${type}:${check.normalized}`)} and d.deleted_at is null)`,
      );
    }
    if (cursor)
      conds.push(
        sql`(${patients.createdAt}, ${patients.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`,
      );
    const rows = await ctx.tx
      .select()
      .from(patients)
      .where(and(...conds))
      .orderBy(desc(patients.createdAt), desc(patients.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const alertRows = page.length
      ? await ctx.tx
          .select({ patientId: patientAlerts.patientId, severity: patientAlerts.severity })
          .from(patientAlerts)
          .where(
            and(
              inArray(
                patientAlerts.patientId,
                page.map((p) => p.id),
              ),
              eq(patientAlerts.active, true),
              isNull(patientAlerts.deletedAt),
            ),
          )
      : [];
    const now = ctx.services.now();
    const items = await Promise.all(
      page.map(async (p) => {
        const profile = await openJson<Profile>(
          ctx.services.crypto,
          'patients',
          'profile',
          p.id,
          p.profileCiphertext,
        );
        const fullName = await decryptName(ctx, p);
        const birth = p.birthDateCiphertext
          ? await openText(ctx.services.crypto, 'patients', 'birth_date', p.id, p.birthDateCiphertext)
          : null;
        const alerts = alertRows.filter((a) => a.patientId === p.id);
        return {
          id: p.id,
          recordNumber: p.recordNumber,
          displayName: profile?.socialName || fullName,
          socialName: profile?.socialName ?? null,
          age: age(birth, now),
          status: p.status,
          primaryClinicId: p.primaryClinicId,
          lastVisitAt: isoOrNull(p.lastVisitAt),
          nextVisitAt: isoOrNull(p.nextVisitAt),
          alertCount: alerts.length,
          criticalAlert: alerts.some((a) => a.severity === 'critical' || a.severity === 'high'),
          archived: !!p.deletedAt,
        };
      }),
    );
    const last = page[page.length - 1];
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null,
    };
  },
});

/** The documents a patient of a country can have (the new-patient form's choices). */
export const listDocumentTypes = defineAction({
  ...base,
  id: 'patients.document_types',
  method: 'GET',
  path: '/patient-document-types',
  summary: S('Tipos de documento do paciente', 'Patient document types', 'Tipos de documento del paciente'),
  permission: 'patients.patient.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ country: zCountry().optional() }),
  output: z.object({
    country: z.string(),
    items: z.array(z.object({ id: z.string(), abbreviation: z.string(), taxId: z.boolean() })),
  }),
  handler: async (ctx, input) => {
    const [org] = await ctx.tx
      .select({ country: organizations.countryCode })
      .from(organizations)
      .where(eq(organizations.id, orgOf(ctx)));
    const country = input.country ?? org?.country ?? 'BR';
    return { country, items: patientDocumentTypes(country) };
  },
});

export const getPatient = defineAction({
  ...base,
  id: 'patients.get',
  method: 'GET',
  path: '/patients/{patientId}',
  summary: S('Ficha do paciente', 'Patient record', 'Ficha del paciente'),
  permission: 'patients.patient.read',
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ patientId: zId() }),
  output: zPatientDetail,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId, { includeArchived: true });
    await assertPatientAccess(ctx, 'patients.patient.read', p);
    await ctx.audit({ action: 'patients.get', targetType: 'patient', targetId: p.id });
    return patientDetail(ctx, p);
  },
});

export const updatePatient = defineAction({
  ...base,
  id: 'patients.update',
  method: 'PATCH',
  path: '/patients/{patientId}',
  summary: S('Corrigir dados do paciente', 'Correct patient details', 'Corregir datos del paciente'),
  permission: 'patients.patient.update',
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    patientId: zId(),
    fullName: z.string().trim().min(2).max(160).optional(),
    birthDate: zDate().nullable().optional(),
    country: zCountry().optional(),
    preferredLocale: z.enum(['pt-BR', 'en', 'es']).optional(),
    primaryClinicId: zId().nullable().optional(),
    responsibleProfessionalId: zId().nullable().optional(),
    status: z.enum(['active', 'inactive', 'deceased']).optional(),
    ...partialShape(zProfile),
  }),
  output: zPatientDetail,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId, { lock: true });
    const before =
      (await openJson<Profile>(ctx.services.crypto, 'patients', 'profile', p.id, p.profileCiphertext)) ?? {};
    const profile: Profile = { ...before };
    for (const k of Object.keys(zProfile) as (keyof Profile)[])
      if (k in input) (profile as Record<string, unknown>)[k] = (input as Record<string, unknown>)[k] ?? null;
    const set: Partial<typeof patients.$inferInsert> = {
      profileCiphertext: sealJson(ctx.services.crypto, 'patients', 'profile', p.id, profile),
    };
    if (input.fullName)
      set.fullNameCiphertext = sealText(ctx.services.crypto, 'patients', 'full_name', p.id, input.fullName);
    if (input.birthDate !== undefined) {
      set.birthDateCiphertext = input.birthDate
        ? sealText(ctx.services.crypto, 'patients', 'birth_date', p.id, input.birthDate)
        : null;
      set.birthYear = input.birthDate ? Number(input.birthDate.slice(0, 4)) : null;
    }
    if (input.country) set.country = input.country;
    if (input.preferredLocale) set.preferredLocale = input.preferredLocale;
    if (input.primaryClinicId !== undefined) set.primaryClinicId = input.primaryClinicId;
    if (input.responsibleProfessionalId !== undefined)
      set.responsibleProfessionalId = input.responsibleProfessionalId;
    if (input.status) set.status = input.status;
    const [row] = await ctx.tx.update(patients).set(set).where(eq(patients.id, p.id)).returning();
    if (input.fullName || 'socialName' in input) {
      await writeSearchTerms(ctx, p, [
        input.fullName ?? (await decryptName(ctx, p)),
        ...(profile.socialName ? [profile.socialName] : []),
      ]);
    }
    // LGPD correction: the audit keeps which fields changed (values stay encrypted, never in the log).
    await ctx.audit({
      action: 'patients.update',
      targetType: 'patient',
      targetId: p.id,
      metadata: { fields: Object.keys(input).filter((k) => k !== 'patientId') },
    });
    return patientDetail(ctx, row!);
  },
});

export const archivePatient = defineAction({
  ...base,
  id: 'patients.archive',
  method: 'POST',
  path: '/patients/{patientId}/archive',
  summary: S('Arquivar paciente', 'Archive a patient', 'Archivar paciente'),
  permission: 'patients.patient.archive',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ patientId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId, { lock: true });
    await ctx.tx
      .update(patients)
      .set({
        deletedAt: ctx.services.now(),
        deletedBy: ctx.actor?.userId ?? null,
        deletionReason: input.reason,
      })
      .where(eq(patients.id, p.id));
    await ctx.audit({
      action: 'patients.archive',
      targetType: 'patient',
      targetId: p.id,
      reason: input.reason,
    });
    return OK;
  },
});

export const restorePatient = defineAction({
  ...base,
  id: 'patients.restore',
  method: 'POST',
  path: '/patients/{patientId}/restore',
  summary: S('Restaurar paciente', 'Restore a patient', 'Restaurar paciente'),
  permission: 'patients.patient.archive',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ patientId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId, { includeArchived: true, lock: true });
    if (!p.deletedAt) throw new AppError('invalid_state', { details: { reason: 'not_archived' } });
    await ctx.tx
      .update(patients)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null })
      .where(eq(patients.id, p.id));
    await ctx.audit({
      action: 'patients.restore',
      targetType: 'patient',
      targetId: p.id,
      before: { deletionReason: p.deletionReason },
    });
    return OK;
  },
});

export const addContact = defineAction({
  ...base,
  id: 'patients.contacts.add',
  method: 'POST',
  path: '/patients/{patientId}/contacts',
  summary: S('Adicionar telefone ou e-mail', 'Add a phone or e-mail', 'Agregar teléfono o correo'),
  permission: 'patients.patient.update',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  input: zContactIn.extend({ patientId: zId() }),
  output: zPatientDetail,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await insertContact(ctx, p, input);
    return patientDetail(ctx, p);
  },
});

export const removeContact = defineAction({
  ...base,
  id: 'patients.contacts.remove',
  method: 'POST',
  path: '/patients/{patientId}/contacts/{contactId}/remove',
  summary: S('Remover telefone ou e-mail', 'Remove a phone or e-mail', 'Quitar teléfono o correo'),
  permission: 'patients.patient.update',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ patientId: zId(), contactId: zId(), reason: zReason() }),
  output: zPatientDetail,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    const r = await ctx.tx
      .update(patientContacts)
      .set({
        deletedAt: ctx.services.now(),
        deletedBy: ctx.actor?.userId ?? null,
        deletionReason: input.reason,
        isPrimary: false,
      })
      .where(
        and(
          eq(patientContacts.id, input.contactId),
          eq(patientContacts.patientId, p.id),
          isNull(patientContacts.deletedAt),
        ),
      )
      .returning({ id: patientContacts.id });
    if (!r.length) throw new AppError('not_found', { details: { resource: 'contact' } });
    return patientDetail(ctx, p);
  },
});

export const addDocument = defineAction({
  ...base,
  id: 'patients.documents.add',
  method: 'POST',
  path: '/patients/{patientId}/documents',
  summary: S('Adicionar documento', 'Add a document', 'Agregar documento'),
  permission: 'patients.patient.update',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  input: zDocumentIn.extend({ patientId: zId() }),
  output: zPatientDetail,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await insertDocument(ctx, p, input);
    return patientDetail(ctx, p);
  },
});

export const removeDocument = defineAction({
  ...base,
  id: 'patients.documents.remove',
  method: 'POST',
  path: '/patients/{patientId}/documents/{documentId}/remove',
  summary: S('Remover documento', 'Remove a document', 'Quitar documento'),
  permission: 'patients.patient.update',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ patientId: zId(), documentId: zId(), reason: zReason() }),
  output: zPatientDetail,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    const r = await ctx.tx
      .update(patientDocuments)
      .set({
        deletedAt: ctx.services.now(),
        deletedBy: ctx.actor?.userId ?? null,
        deletionReason: input.reason,
      })
      .where(
        and(
          eq(patientDocuments.id, input.documentId),
          eq(patientDocuments.patientId, p.id),
          isNull(patientDocuments.deletedAt),
        ),
      )
      .returning({ id: patientDocuments.id });
    if (!r.length) throw new AppError('not_found', { details: { resource: 'document' } });
    return patientDetail(ctx, p);
  },
});

// ── Alerts (allergies, contraindications) ──────────────────────────────────────────────
export const listAlerts = defineAction({
  ...base,
  id: 'patients.alerts.list',
  method: 'GET',
  path: '/patients/{patientId}/alerts',
  summary: S(
    'Alergias e contraindicações',
    'Allergies and contraindications',
    'Alergias y contraindicaciones',
  ),
  permission: 'patients.alert.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId(), includeInactive: z.coerce.boolean().optional() }),
  output: z.object({ items: z.array(zAlert) }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, 'patients.alert.read', p);
    const rows = await ctx.tx
      .select()
      .from(patientAlerts)
      .where(
        and(
          eq(patientAlerts.patientId, p.id),
          isNull(patientAlerts.deletedAt),
          input.includeInactive ? undefined : eq(patientAlerts.active, true),
        ),
      )
      .orderBy(desc(patientAlerts.createdAt));
    return { items: await alertsOut(ctx, rows) };
  },
});

const zAlertIn = {
  kind: z.enum(['allergy', 'contraindication', 'condition', 'medication']),
  severity: z.enum(['low', 'moderate', 'high', 'critical']).default('moderate'),
  description: z.string().trim().min(2).max(2000),
  blocks: z
    .array(z.string().regex(/^[a-z][a-z0-9_]*$/))
    .max(20)
    .default([]),
};

export const createAlert = defineAction({
  ...base,
  id: 'patients.alerts.create',
  method: 'POST',
  path: '/patients/{patientId}/alerts',
  summary: S(
    'Registrar alergia ou contraindicação',
    'Record an allergy or contraindication',
    'Registrar alergia o contraindicación',
  ),
  permission: 'patients.alert.manage',
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ patientId: zId(), ...zAlertIn }),
  output: zAlert,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    const id = newId();
    const [row] = await ctx.tx
      .insert(patientAlerts)
      .values({
        id,
        patientId: p.id,
        organizationId: p.organizationId,
        kind: input.kind,
        severity: input.severity,
        blocks: input.blocks,
        descriptionCiphertext: sealText(
          ctx.services.crypto,
          'patient_alerts',
          'description',
          id,
          input.description,
        ),
        recordedBy: actor.userId,
      })
      .returning();
    await ctx.audit({
      action: 'patients.alerts.create',
      targetType: 'patient_alert',
      targetId: id,
      after: { patientId: p.id, kind: input.kind, severity: input.severity, blocks: input.blocks },
    });
    return (await alertsOut(ctx, [row!]))[0]!;
  },
});

export const updateAlert = defineAction({
  ...base,
  id: 'patients.alerts.update',
  method: 'PATCH',
  path: '/patients/{patientId}/alerts/{alertId}',
  summary: S(
    'Atualizar alergia ou contraindicação',
    'Update an allergy or contraindication',
    'Actualizar alergia o contraindicación',
  ),
  permission: 'patients.alert.manage',
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    patientId: zId(),
    alertId: zId(),
    severity: zAlertIn.severity.optional(),
    description: zAlertIn.description.optional(),
    blocks: zAlertIn.blocks.optional(),
    active: z.boolean().optional(),
  }),
  output: zAlert,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    const set: Partial<typeof patientAlerts.$inferInsert> = {};
    if (input.severity) set.severity = input.severity;
    if (input.blocks) set.blocks = input.blocks;
    if (input.active !== undefined) set.active = input.active;
    if (input.description)
      set.descriptionCiphertext = sealText(
        ctx.services.crypto,
        'patient_alerts',
        'description',
        input.alertId,
        input.description,
      );
    const [row] = await ctx.tx
      .update(patientAlerts)
      .set(set)
      .where(
        and(
          eq(patientAlerts.id, input.alertId),
          eq(patientAlerts.patientId, p.id),
          isNull(patientAlerts.deletedAt),
        ),
      )
      .returning();
    if (!row) throw new AppError('not_found', { details: { resource: 'alert' } });
    return (await alertsOut(ctx, [row]))[0]!;
  },
});

// ── Consents ───────────────────────────────────────────────────────────────────────────
/**
 * Records a consent with its evidence (who, when, from where) and audits it. Shared by the staff
 * action (`consents.record`) and the patient's own grants in the portal (method `portal`).
 */
export async function insertConsentRow(
  ctx: ActionContext,
  p: { id: string; organizationId: string },
  v: {
    clinicId: string | null;
    purpose: string;
    textVersion: string;
    method: 'attested' | 'signed' | 'portal';
    sessionId?: string | null;
    documentId?: string | null;
    recordedBy: string | null;
    evidence?: Record<string, unknown>;
  },
) {
  if (!PURPOSES.has(v.purpose)) throw new AppError('validation_failed', { details: { fields: { purpose: 'unknown_purpose' } } });
  const id = newId();
  const [row] = await ctx.tx
    .insert(patientConsents)
    .values({
      id,
      patientId: p.id,
      organizationId: p.organizationId,
      clinicId: v.clinicId,
      purpose: v.purpose,
      textVersion: v.textVersion,
      method: v.method,
      sessionId: v.sessionId ?? null,
      documentId: v.documentId ?? null,
      grantedAt: ctx.services.now(),
      recordedBy: v.recordedBy,
      evidence: {
        ip: ctx.request.ip,
        userAgent: ctx.request.userAgent,
        deviceUuid: ctx.request.deviceUuid,
        requestId: ctx.request.requestId,
        ...(v.evidence ?? {}),
      },
    })
    .returning();
  await ctx.audit({
    action: 'consents.record',
    targetType: 'patient_consent',
    targetId: id,
    after: { patientId: p.id, purpose: v.purpose, textVersion: v.textVersion, method: v.method },
  });
  return row!;
}

/**
 * Records the revocation of an active consent (the row stays: when it was granted and when it
 * ended). Shared by the staff action (`consents.revoke`) and the patient's revocation in the
 * portal, whose evidence (IP, device, portal account) is kept with the consent.
 */
export async function revokeConsentRow(
  ctx: ActionContext,
  patientId: string,
  consentId: string,
  v: { reason: string; revokedBy: string | null; evidence?: Record<string, unknown> },
) {
  const [current] = await ctx.tx
    .select()
    .from(patientConsents)
    .where(
      and(
        eq(patientConsents.id, consentId),
        eq(patientConsents.patientId, patientId),
        isNull(patientConsents.revokedAt),
        isNull(patientConsents.deletedAt),
      ),
    )
    .for('update');
  if (!current) throw new AppError('not_found', { details: { resource: 'consent' } });
  const now = ctx.services.now();
  const [row] = await ctx.tx
    .update(patientConsents)
    .set({
      revokedAt: now,
      revokedBy: v.revokedBy,
      revocationReason: v.reason,
      ...(v.evidence
        ? {
            evidence: {
              ...current.evidence,
              revocation: {
                ip: ctx.request.ip,
                userAgent: ctx.request.userAgent,
                deviceUuid: ctx.request.deviceUuid,
                requestId: ctx.request.requestId,
                ...v.evidence,
              },
            },
          }
        : {}),
    })
    .where(eq(patientConsents.id, current.id))
    .returning();
  await ctx.audit({
    action: 'consents.revoke',
    targetType: 'patient_consent',
    targetId: current.id,
    reason: v.reason,
    before: { revokedAt: null },
    after: { patientId, purpose: current.purpose, revokedAt: iso(now), via: v.evidence ? 'portal' : 'staff' },
  });
  return row!;
}

export const recordConsent = defineAction({
  ...base,
  id: 'consents.record',
  method: 'POST',
  path: '/patients/{patientId}/consents',
  summary: S(
    'Registrar o consentimento do paciente',
    'Record the patient’s consent',
    'Registrar el consentimiento del paciente',
  ),
  permission: 'patients.consent.record',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    patientId: zId(),
    purpose: z.string().refine((p) => PURPOSES.has(p), 'unknown_purpose'),
    sessionId: zId().nullish(),
    textVersion: z.string().trim().min(1).max(40),
    method: z.enum(['attested', 'signed', 'portal']).default('attested'),
    documentId: zId().nullish(),
  }),
  output: zConsent,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    const row = await insertConsentRow(ctx, p, {
      clinicId: ctx.tenant.clinicId,
      purpose: input.purpose,
      textVersion: input.textVersion,
      method: input.method,
      sessionId: input.sessionId ?? null,
      documentId: input.documentId ?? null,
      recordedBy: actor.userId,
    });
    return consentOut(row);
  },
});

export const listConsents = defineAction({
  ...base,
  id: 'consents.list',
  method: 'GET',
  path: '/patients/{patientId}/consents',
  summary: S('Consentimentos do paciente', 'Patient consents', 'Consentimientos del paciente'),
  permission: 'patients.consent.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId() }),
  output: z.object({ items: z.array(zConsent) }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, 'patients.consent.read', p);
    const rows = await ctx.tx
      .select()
      .from(patientConsents)
      .where(and(eq(patientConsents.patientId, p.id), isNull(patientConsents.deletedAt)))
      .orderBy(desc(patientConsents.grantedAt));
    return { items: rows.map(consentOut) };
  },
});

export const revokeConsent = defineAction({
  ...base,
  id: 'consents.revoke',
  method: 'POST',
  path: '/patients/{patientId}/consents/{consentId}/revoke',
  summary: S(
    'Registrar a revogação de um consentimento',
    'Record a consent revocation',
    'Registrar la revocación de un consentimiento',
  ),
  permission: 'patients.consent.revoke',
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ patientId: zId(), consentId: zId(), reason: zReason() }),
  output: zConsent,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    return consentOut(await revokeConsentRow(ctx, p.id, input.consentId, { reason: input.reason, revokedBy: actor.userId }));
  },
});

export const patientActions = [
  createPatient,
  listPatients,
  listDocumentTypes,
  getPatient,
  updatePatient,
  archivePatient,
  restorePatient,
  addContact,
  removeContact,
  addDocument,
  removeDocument,
  listAlerts,
  createAlert,
  updateAlert,
  recordConsent,
  listConsents,
  revokeConsent,
];

export { fold };
