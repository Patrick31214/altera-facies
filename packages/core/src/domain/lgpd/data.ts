import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  agendaBookings,
  anamnesisForms,
  anamnesisResponses,
  clinicalRecords,
  clinics,
  conversations,
  documents,
  lgpdRequests,
  messages,
  organizations,
  passportLinks,
  passportViews,
  patientAlerts,
  patientConsents,
  patientContacts,
  patientDocuments,
  patientPhotos,
  patients,
  paymentCharges,
  portalPhotoShares,
  procedures,
  recordAmendments,
  recordApplications,
  storedObjects,
  treatmentSessions,
  users,
  type Tx,
} from '@af/db';
import type { Services } from '../../actions/types';
import { L, type Locale, type LocalizedText } from '../../i18n/index';
import { openBuffer, openObjectKey } from '../../platform/envelope';
import { openJson, openText } from '../clinical/crypto';

/**
 * Everything the organization holds about one patient, decrypted for the patient's own copy
 * (LGPD art. 18, II and V): the record, contacts and identity documents, alerts, consents,
 * anamnesis answers, sessions and signed clinical records (with amendments), documents
 * (metadata), the photos the clinic already shows the patient, messages, appointments, payments,
 * Passport links with their openings and the privacy requests. Archived rows are included and
 * marked (nothing is ever hard-deleted, so the copy is complete).
 */
type Row = Record<string, unknown>;
interface Profile {
  socialName?: string | null;
  sex?: string | null;
  gender?: string | null;
  occupation?: string | null;
  address?: Record<string, unknown> | null;
  emergencyContact?: Record<string, unknown> | null;
  notes?: string | null;
}

export interface PatientData {
  readonly json: Record<string, unknown>;
  readonly photos: { name: string; data: Buffer }[];
  readonly counts: Record<string, number>;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
/** Long histories are exported in full, read in pages (millions of rows across tenants). */
const PAGE = 2_000;
const MAX_MESSAGES = 50_000;
const MAX_PHOTOS = 500;

async function names(tx: Tx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map();
  const rows = await tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function collectPatientData(tx: Tx, services: Services, patientId: string, orgId: string): Promise<PatientData> {
  const crypto = services.crypto;
  const [p] = await tx.select().from(patients).where(and(eq(patients.id, patientId), eq(patients.organizationId, orgId)));
  if (!p) throw new Error(`patient ${patientId} not found`);
  const [[org], clinicRows] = await Promise.all([tx.select({ name: organizations.name, legalName: organizations.legalName }).from(organizations).where(eq(organizations.id, orgId)), tx.select({ id: clinics.id, name: clinics.name }).from(clinics).where(eq(clinics.organizationId, orgId))]);
  const clinicName = new Map(clinicRows.map((c) => [c.id, c.name]));
  const profile = (await openJson<Profile>(crypto, 'patients', 'profile', p.id, p.profileCiphertext)) ?? {};
  const fullName = await openText(crypto, 'patients', 'full_name', p.id, p.fullNameCiphertext);
  const birthDate = p.birthDateCiphertext ? await openText(crypto, 'patients', 'birth_date', p.id, p.birthDateCiphertext) : null;

  const [contactRows, docRows, alertRows, consentRows, anamRows, sessionRows, recordRows, documentRows, linkRows, requestRows, chargeRows] = await Promise.all([
    tx.select().from(patientContacts).where(eq(patientContacts.patientId, p.id)).orderBy(asc(patientContacts.createdAt)),
    tx.select().from(patientDocuments).where(eq(patientDocuments.patientId, p.id)).orderBy(asc(patientDocuments.createdAt)),
    tx.select().from(patientAlerts).where(eq(patientAlerts.patientId, p.id)).orderBy(asc(patientAlerts.createdAt)),
    tx.select().from(patientConsents).where(eq(patientConsents.patientId, p.id)).orderBy(asc(patientConsents.grantedAt)),
    tx.select({ r: anamnesisResponses, formName: anamnesisForms.name }).from(anamnesisResponses).leftJoin(anamnesisForms, eq(anamnesisForms.id, anamnesisResponses.formId)).where(eq(anamnesisResponses.patientId, p.id)).orderBy(asc(anamnesisResponses.createdAt)),
    tx.select({ s: treatmentSessions, procedure: procedures.name }).from(treatmentSessions).leftJoin(procedures, eq(procedures.id, treatmentSessions.procedureId)).where(eq(treatmentSessions.patientId, p.id)).orderBy(asc(treatmentSessions.startsAt)),
    tx.select().from(clinicalRecords).where(and(eq(clinicalRecords.patientId, p.id), eq(clinicalRecords.status, 'signed'))).orderBy(asc(clinicalRecords.signedAt)),
    tx.select().from(documents).where(eq(documents.patientId, p.id)).orderBy(asc(documents.issuedAt)),
    tx.select().from(passportLinks).where(eq(passportLinks.patientId, p.id)).orderBy(asc(passportLinks.createdAt)),
    tx.select().from(lgpdRequests).where(eq(lgpdRequests.patientId, p.id)).orderBy(asc(lgpdRequests.createdAt)),
    tx.select().from(paymentCharges).where(and(eq(paymentCharges.organizationId, orgId), eq(paymentCharges.purpose, 'patient'), eq(paymentCharges.payerPartyType, 'patient'), eq(paymentCharges.payerPartyId, p.id))).orderBy(asc(paymentCharges.createdAt)),
  ]);
  const recordIds = recordRows.map((r) => r.id);
  const sessionIds = sessionRows.map((r) => r.s.id);
  const [applicationRows, amendmentRows, bookingRows, viewRows] = await Promise.all([
    recordIds.length ? tx.select().from(recordApplications).where(and(inArray(recordApplications.recordId, recordIds), isNull(recordApplications.deletedAt))).orderBy(asc(recordApplications.position)) : Promise.resolve([]),
    recordIds.length ? tx.select().from(recordAmendments).where(inArray(recordAmendments.recordId, recordIds)).orderBy(asc(recordAmendments.createdAt)) : Promise.resolve([]),
    sessionIds.length ? tx.select().from(agendaBookings).where(inArray(agendaBookings.sessionId, sessionIds)).orderBy(asc(agendaBookings.startsAt)) : Promise.resolve([]),
    linkRows.length ? tx.select().from(passportViews).where(eq(passportViews.patientId, p.id)).orderBy(asc(passportViews.viewedAt)) : Promise.resolve([]),
  ]);
  const people = await names(tx, [
    ...sessionRows.map((r) => r.s.professionalId),
    ...recordRows.map((r) => r.professionalId),
    ...documentRows.map((d) => d.professionalId),
    ...amendmentRows.map((a) => a.authorId),
    p.responsibleProfessionalId,
  ]);
  const who = (id: string | null) => (id ? (people.get(id) ?? null) : null);
  const archived = (r: { deletedAt: Date | null }) => (r.deletedAt ? { archivedAt: iso(r.deletedAt) } : {});

  const contacts: Row[] = await Promise.all(contactRows.map(async (c) => ({ kind: c.kind, value: await openText(crypto, 'patient_contacts', 'value', c.id, c.valueCiphertext), label: c.label, primary: c.isPrimary, whatsapp: c.whatsapp, verifiedAt: iso(c.verifiedAt), ...archived(c) })));
  const identityDocuments: Row[] = await Promise.all(docRows.map(async (d) => ({ country: d.country, type: d.type, value: await openText(crypto, 'patient_documents', 'value', d.id, d.valueCiphertext), ...archived(d) })));
  const alerts: Row[] = await Promise.all(alertRows.map(async (a) => ({ kind: a.kind, severity: a.severity, description: await openText(crypto, 'patient_alerts', 'description', a.id, a.descriptionCiphertext), active: a.active, recordedAt: iso(a.createdAt), ...archived(a) })));
  const consents: Row[] = consentRows.map((c) => ({ purpose: c.purpose, textVersion: c.textVersion, method: c.method, grantedAt: iso(c.grantedAt), revokedAt: iso(c.revokedAt), revocationReason: c.revocationReason, ...archived(c) }));
  const anamnesis: Row[] = await Promise.all(
    anamRows.map(async ({ r, formName }) => ({ form: formName, status: r.status, source: r.source, completedAt: iso(r.completedAt), answers: await openJson<Record<string, unknown>>(crypto, 'anamnesis_responses', 'answers', r.id, r.answersCiphertext), correctionReason: r.correctionReason, ...archived(r) })),
  );
  const sessions: Row[] = sessionRows.map(({ s, procedure }) => ({ number: s.number, startsAt: iso(s.startsAt), endsAt: iso(s.endsAt), status: s.status, clinic: clinicName.get(s.clinicId) ?? null, procedure: procedure ?? s.procedureSummary, professional: who(s.professionalId), ...archived(s) }));
  const appointments: Row[] = await Promise.all(
    bookingRows.map(async (b) => ({
      startsAt: iso(b.startsAt),
      endsAt: iso(b.endsAt),
      clinic: clinicName.get(b.clinicId) ?? null,
      confirmation: b.confirmationStatus,
      confirmedAt: iso(b.confirmationAt),
      checkedInAt: iso(b.checkedInAt),
      cancelledAt: iso(b.cancelledAt),
      cancellationReason: b.cancellationReason,
      noShowAt: iso(b.noShowAt),
      notes: b.notesCiphertext ? await openText(crypto, 'agenda_bookings', 'notes', b.id, b.notesCiphertext) : null,
      ...archived(b),
    })),
  );
  const records: Row[] = await Promise.all(
    recordRows.map(async (r) => ({
      signedAt: iso(r.signedAt),
      clinic: clinicName.get(r.clinicId) ?? null,
      professional: who(r.professionalId),
      sessionNumber: sessionRows.find((x) => x.s.id === r.sessionId)?.s.number ?? null,
      returnOn: r.returnOn,
      intercurrence: r.intercurrence,
      content: await openJson<Record<string, unknown>>(crypto, 'clinical_records', 'content', r.id, r.contentCiphertext),
      applications: applicationRows.filter((a) => a.recordId === r.id).map((a) => ({ productKind: a.productKind, product: a.productName, lot: a.lotCode, region: a.regionId, side: a.side, quantity: Number(a.quantity), unit: a.unit, depth: a.depth, technique: a.technique })),
      amendments: await Promise.all(amendmentRows.filter((a) => a.recordId === r.id).map(async (a) => ({ at: iso(a.createdAt), author: who(a.authorId), reason: a.reason, signedAt: iso(a.signedAt), content: await openJson<Record<string, unknown>>(crypto, 'record_amendments', 'content', a.id, a.contentCiphertext) }))),
      ...archived(r),
    })),
  );
  const issuedDocuments: Row[] = documentRows.map((d) => ({ title: d.title, kind: d.kind, status: d.status, issuedAt: iso(d.issuedAt), professional: who(d.professionalId), patientSignedAt: iso(d.patientSignedAt), professionalSignedAt: iso(d.professionalSignedAt), pages: d.pageCount, sha256: d.currentSha256, ...archived(d) }));
  const payments: Row[] = chargeRows.map((c) => ({ description: c.description, amount: c.amountCents / 100, currency: c.currency, refunded: c.refundedCents / 100, status: c.status, method: c.method, installments: c.installments, createdAt: iso(c.createdAt), paidAt: iso(c.paidAt), canceledAt: iso(c.canceledAt) }));
  const passport: Row[] = linkRows.map((l) => ({
    createdAt: iso(l.createdAt),
    createdVia: l.createdVia,
    sections: l.sections,
    recipient: l.recipientLabel,
    expiresAt: iso(l.expiresAt),
    revokedAt: iso(l.revokedAt),
    views: viewRows.filter((v) => v.linkId === l.id).map((v) => ({ at: iso(v.viewedAt), device: v.device })),
  }));
  const privacyRequests: Row[] = await Promise.all(
    requestRows.map(async (r) => ({
      kind: r.kind,
      status: r.status,
      section: r.section,
      createdAt: iso(r.createdAt),
      dueAt: iso(r.dueAt),
      decidedAt: iso(r.decidedAt),
      legalBasis: r.legalBasis,
      details: r.detailsCiphertext ? await openText(crypto, 'lgpd_requests', 'details', r.id, r.detailsCiphertext) : null,
      decision: r.decisionCiphertext ? await openText(crypto, 'lgpd_requests', 'decision', r.id, r.decisionCiphertext) : null,
    })),
  );
  const messageList = await collectMessages(tx, services, p.id);
  const photos = await collectPhotos(tx, services, p.id);

  const json = {
    format: 'af-patient-export/1',
    generatedAt: iso(services.now()),
    controller: { name: org?.name ?? null, legalName: org?.legalName ?? null },
    patient: {
      recordNumber: p.recordNumber,
      fullName,
      socialName: profile.socialName ?? null,
      birthDate,
      sex: profile.sex ?? null,
      gender: profile.gender ?? null,
      occupation: profile.occupation ?? null,
      address: profile.address ?? null,
      emergencyContact: profile.emergencyContact ?? null,
      notes: profile.notes ?? null,
      country: p.country,
      preferredLocale: p.preferredLocale,
      status: p.status,
      primaryClinic: p.primaryClinicId ? (clinicName.get(p.primaryClinicId) ?? null) : null,
      responsibleProfessional: who(p.responsibleProfessionalId),
      createdAt: iso(p.createdAt),
      ...archived(p),
    },
    contacts,
    identityDocuments,
    alerts,
    consents,
    anamnesis,
    sessions,
    clinicalRecords: records,
    documents: issuedDocuments,
    photos: photos.list,
    messages: messageList,
    appointments,
    payments,
    passportLinks: passport,
    privacyRequests,
  };
  const counts = {
    contacts: contacts.length,
    identityDocuments: identityDocuments.length,
    alerts: alerts.length,
    consents: consents.length,
    anamnesis: anamnesis.length,
    sessions: sessions.length,
    clinicalRecords: records.length,
    documents: issuedDocuments.length,
    photos: photos.files.length,
    messages: messageList.length,
    appointments: appointments.length,
    payments: payments.length,
    passportLinks: passport.length,
    privacyRequests: privacyRequests.length,
  };
  return { json, photos: photos.files, counts };
}

async function collectMessages(tx: Tx, services: Services, patientId: string): Promise<Row[]> {
  const convs = await tx.select({ id: conversations.id, channel: conversations.channel, clinicId: conversations.clinicId }).from(conversations).where(eq(conversations.patientId, patientId));
  if (!convs.length) return [];
  const out: Row[] = [];
  let cursor: { at: Date; id: string } | null = null;
  for (;;) {
    const page: (typeof messages.$inferSelect)[] = await tx
      .select()
      .from(messages)
      .where(and(inArray(messages.conversationId, convs.map((c) => c.id)), cursor ? or(sql`${messages.createdAt} > ${cursor.at}`, and(eq(messages.createdAt, cursor.at), sql`${messages.id} > ${cursor.id}`)) : undefined))
      .orderBy(asc(messages.createdAt), asc(messages.id))
      .limit(PAGE);
    for (const m of page) {
      out.push({
        at: iso(m.createdAt),
        channel: m.channel,
        direction: m.direction,
        from: m.direction === 'inbound' ? 'patient' : m.authorType,
        kind: m.kind,
        text: m.bodyCiphertext ? await openText(services.crypto, 'messages', 'body', m.id, m.bodyCiphertext).catch(() => null) : null,
        status: m.status,
      });
    }
    const last = page.at(-1);
    if (page.length < PAGE || !last || out.length >= MAX_MESSAGES) break;
    cursor = { at: last.createdAt, id: last.id };
  }
  return out;
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' };

/** The standardized photos the clinic already shows the patient in the portal (files in `fotos/`). */
async function collectPhotos(tx: Tx, services: Services, patientId: string) {
  const rows = await tx
    .select({ photo: patientPhotos, object: storedObjects })
    .from(portalPhotoShares)
    .innerJoin(patientPhotos, eq(patientPhotos.id, portalPhotoShares.photoId))
    .innerJoin(storedObjects, eq(storedObjects.id, patientPhotos.objectId))
    .where(and(eq(portalPhotoShares.patientId, patientId), isNull(portalPhotoShares.deletedAt), isNull(patientPhotos.deletedAt), eq(patientPhotos.patientId, patientId), eq(storedObjects.status, 'available')))
    .orderBy(asc(patientPhotos.takenAt), asc(patientPhotos.id))
    .limit(MAX_PHOTOS);
  const files: { name: string; data: Buffer }[] = [];
  const list: Row[] = [];
  for (const { photo, object } of rows) {
    if (!object.dekCiphertext || !object.iv || !object.authTag) continue;
    const dek = await openObjectKey(services.crypto, object.id, object.dekCiphertext);
    const data = openBuffer(dek, object.id, 'original', await services.storage.getBuffer(object.objectKey), object.iv, object.authTag);
    const name = `fotos/${photo.takenAt.toISOString().slice(0, 10)}-${photo.angle}-${photo.id.slice(-6)}.${EXT[object.contentType ?? ''] ?? 'bin'}`;
    files.push({ name, data });
    list.push({ file: name, takenAt: iso(photo.takenAt), angle: photo.angle, expression: photo.expression });
  }
  return { files, list };
}

// ── The readable summary (resumo.html) ─────────────────────────────────────────────────
const T = {
  title: L('Seus dados', 'Your data', 'Tus datos'),
  intro: L(
    'Cópia dos dados pessoais que {org} mantém sobre você, gerada em {date} (LGPD, art. 18). O arquivo dados.json traz tudo em formato legível por máquina; as fotos estão na pasta fotos.',
    'A copy of the personal data {org} holds about you, generated on {date} (LGPD, art. 18). The file dados.json has everything in machine-readable form; the photos are in the fotos folder.',
    'Copia de los datos personales que {org} mantiene sobre ti, generada el {date} (LGPD, art. 18). El archivo dados.json contiene todo en formato legible por máquina; las fotos están en la carpeta fotos.',
  ),
  patient: L('Cadastro', 'Record', 'Registro'),
  contacts: L('Contatos', 'Contacts', 'Contactos'),
  identityDocuments: L('Documentos de identificação', 'Identity documents', 'Documentos de identidad'),
  alerts: L('Alertas de saúde', 'Health alerts', 'Alertas de salud'),
  consents: L('Consentimentos', 'Consents', 'Consentimientos'),
  anamnesis: L('Anamneses', 'Health questionnaires', 'Anamnesis'),
  sessions: L('Sessões', 'Sessions', 'Sesiones'),
  clinicalRecords: L('Prontuários assinados', 'Signed clinical records', 'Historias clínicas firmadas'),
  documents: L('Documentos emitidos', 'Issued documents', 'Documentos emitidos'),
  photos: L('Fotos', 'Photos', 'Fotos'),
  messages: L('Mensagens', 'Messages', 'Mensajes'),
  appointments: L('Agendamentos', 'Appointments', 'Citas'),
  payments: L('Pagamentos', 'Payments', 'Pagos'),
  passportLinks: L('Links do Beauty Passport', 'Beauty Passport links', 'Enlaces del Beauty Passport'),
  privacyRequests: L('Pedidos de privacidade', 'Privacy requests', 'Solicitudes de privacidad'),
  count: L('{n} registro(s) — detalhes em dados.json', '{n} item(s) — details in dados.json', '{n} registro(s) — detalles en dados.json'),
} satisfies Record<string, LocalizedText>;

const text = (s: unknown): string =>
  s === null || s === undefined ? '—' : typeof s === 'string' ? s : typeof s === 'number' || typeof s === 'boolean' || typeof s === 'bigint' ? String(s) : (JSON.stringify(s) ?? '—');
const esc = (s: unknown) =>
  text(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const fill = (text: string, params: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));

function table(rows: Row[], keys: string[]): string {
  if (!rows.length) return '';
  const head = keys.map((k) => `<th>${esc(k)}</th>`).join('');
  const body = rows
    .slice(0, 200)
    .map((r) => `<tr>${keys.map((k) => `<td>${esc(typeof r[k] === 'object' && r[k] !== null ? JSON.stringify(r[k]) : r[k])}</td>`).join('')}</tr>`)
    .join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/** A self-contained, readable HTML page (no scripts, no external resources). */
export function summaryHtml(data: PatientData, locale: Locale): string {
  const j = data.json as Record<string, Row[] | Row> & { controller: { name: string | null }; generatedAt: string; patient: Row };
  const date = new Date(j.generatedAt).toLocaleString(locale, { timeZone: 'America/Sao_Paulo' });
  const sections: [keyof typeof T, string[]][] = [
    ['contacts', ['kind', 'value', 'primary']],
    ['identityDocuments', ['type', 'value']],
    ['alerts', ['kind', 'severity', 'description', 'active']],
    ['consents', ['purpose', 'textVersion', 'method', 'grantedAt', 'revokedAt']],
    ['anamnesis', ['form', 'status', 'completedAt']],
    ['sessions', ['number', 'startsAt', 'status', 'procedure', 'professional', 'clinic']],
    ['clinicalRecords', ['signedAt', 'professional', 'clinic', 'returnOn']],
    ['documents', ['title', 'status', 'issuedAt']],
    ['photos', ['file', 'takenAt', 'angle']],
    ['messages', ['at', 'channel', 'from', 'text']],
    ['appointments', ['startsAt', 'clinic', 'confirmation', 'cancelledAt']],
    ['payments', ['description', 'amount', 'currency', 'status', 'paidAt']],
    ['passportLinks', ['createdAt', 'recipient', 'expiresAt', 'revokedAt']],
    ['privacyRequests', ['kind', 'status', 'createdAt', 'decidedAt']],
  ];
  const parts = sections.map(([key, cols]) => {
    const rows = (j[key] as Row[] | undefined) ?? [];
    return `<h2>${esc(T[key][locale])}</h2><p class="n">${esc(fill(T.count[locale], { n: rows.length }))}</p>${table(rows, cols)}`;
  });
  const patientRows = Object.entries(j.patient)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</td></tr>`)
    .join('');
  return `<!doctype html><html lang="${esc(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(T.title[locale])}</title><style>body{font:15px/1.5 system-ui,sans-serif;margin:24px auto;max-width:960px;padding:0 16px;color:#222}h1{font-size:24px}h2{font-size:18px;margin-top:28px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #ddd;padding:4px 6px;text-align:left;vertical-align:top;word-break:break-word}.n{color:#666;margin:0 0 6px}</style></head><body><h1>${esc(T.title[locale])}</h1><p>${esc(fill(T.intro[locale], { org: j.controller.name ?? '', date }))}</p><h2>${esc(T.patient[locale])}</h2><table>${patientRows}</table>${parts.join('')}</body></html>`;
}
