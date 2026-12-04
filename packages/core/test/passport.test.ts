import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { PASSPORT_POLICY } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, stepUp, type Harness, type Session } from './harness';
import { asPatient, freshIp, invitedAndSignedIn, portalCall, portalPatient, type PortalClient } from './portal-fixture';

/**
 * Beauty Passport: the computed history (lots, brands, expiry, alerts), share links by the patient
 * and by permitted staff (consent and reason), sections, expiry, access codes, revocation, the
 * view log the patient sees, hashed tokens, permission denials and tenant isolation.
 */
let h: Harness;
let c: ClinicFixture;
let other: ClinicFixture;
let pro: Session;
let pro2: Session;
let rec: Session;
let patientId: string;
let patient: PortalClient & { accountId: string };
let sessionId: string;

const db = <T>(fn: (tx: Parameters<Parameters<typeof withContext>[2]>[0]) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const uuid = () => crypto.randomUUID();
const tokenOf = (url: string) => /\/p\/([\w-]+)$/.exec(url)![1]!;

interface Link {
  id: string;
  status: string;
  sections: string[];
  viewCount: number;
  hasAccessCode: boolean;
  createdVia: string;
  createdByName: string | null;
  recentViews: { device: string; viewer: string }[];
  revokedVia: string | null;
}
interface Passport {
  entries: { procedure: string | null; signed: boolean; applications: { productKind: string; brand: string | null; lotCode: string | null; expiresOn: string | null; regionLabel: string | null }[] }[] | null;
  products: { productName: string; lotCode: string | null; uses: number }[] | null;
  alerts: { description: string; severity: string }[] | null;
  photos: unknown[] | null;
  patient: { displayName: string; passportCode: string };
  summary: { sessions: number; lots: number };
}

const publicOpen = (token: string, input: Record<string, unknown> = {}, ip = freshIp()) =>
  portalCall<{ preview: { status: string; clinicName: string }; passport: Passport }>(h, 'passport.public.open', { token, ...input }, { principal: null, ip });

beforeAll(async () => {
  h = await createHarness('passport');
  c = await clinicFixture(h, { name: 'Clínica Aurora' });
  other = await clinicFixture(h, { name: 'Clínica Outra', founder: c.founder });
  pro = await c.member('professional', 'pro@passport.test', 'Dra. Helena');
  pro2 = await c.member('professional', 'pro2@passport.test', 'Dr. Rafael');
  rec = await c.member('reception', 'rec@passport.test', 'Recepção Ana');
  const filler = await call<{ id: string }>(h, 'stock.products.create', { kind: 'filler', name: 'AH Lábios 1 ml', manufacturer: 'Galderma', stockUnit: 'ml', quantityPerPackage: 1 }, { session: c.owner, tenant: c.tenant });
  const hyal = await call<{ id: string }>(h, 'stock.products.create', { kind: 'hyaluronidase', name: 'Hialuronidase 2000 UTR', stockUnit: 'vial', quantityPerPackage: 1 }, { session: c.owner, tenant: c.tenant });
  await call(h, 'stock.lots.receive', { productId: filler.id, code: 'AH-23F9', expiresOn: day(300), packages: 3 }, { session: c.owner, tenant: c.tenant });
  await call(h, 'stock.lots.receive', { productId: hyal.id, code: 'HY-77', expiresOn: day(200), packages: 2 }, { session: c.owner, tenant: c.tenant });
  const proc = await call<{ id: string }>(h, 'procedures.create', { name: 'Preenchimento labial', category: 'filler', durationMinutes: 60 }, { session: c.owner, tenant: c.tenant });
  const pp = await portalPatient(h, c, { name: 'Helena Duarte', email: 'helena@passport.test', responsibleProfessionalId: pro.userId });
  patientId = pp.patientId;
  patient = await invitedAndSignedIn(h, c, pp);
  sessionId = (await call<{ id: string }>(h, 'sessions.create', { patientId, procedureId: proc.id, startsAt: new Date(Date.now() - 3_600_000).toISOString() }, { session: pro, tenant: c.tenant })).id;
  await call(h, 'sessions.status', { sessionId, status: 'in_progress' }, { session: pro, tenant: c.tenant });
  const record = await call<{ id: string }>(
    h,
    'records.create',
    {
      sessionId,
      transcript: '',
      notes: 'Lábio superior, microcânula 25G.',
      applications: [
        { id: uuid(), productKind: 'filler', region: { id: 'upper_lip', side: 'midline' }, quantity: { value: 0.5, unit: 'ml' }, lot: { code: 'AH-23F9' }, depth: 'submucosa', technique: 'microcânula 25G' },
        { id: uuid(), productKind: 'hyaluronidase', region: { id: 'upper_lip', side: 'left' }, quantity: { value: 1, unit: 'vial' }, lot: { code: 'HY-77' } },
      ],
      unparsedFragments: [],
      warnings: [],
    },
    { session: pro, tenant: c.tenant },
  );
  await stepUp(h, pro);
  await call(h, 'records.sign', { recordId: record.id }, { session: pro, tenant: c.tenant });
  await call(h, 'sessions.status', { sessionId, status: 'completed' }, { session: pro, tenant: c.tenant });
  await call(h, 'patients.alerts.create', { patientId, kind: 'allergy', severity: 'critical', description: 'Alergia a lidocaína', blocks: ['lidocaine'] }, { session: pro, tenant: c.tenant });
});
afterAll(async () => {
  await h.close();
});

describe('the computed history', () => {
  it('lists the completed session with products, brands, lots and expiry (hyaluronidase included) and the alerts', async () => {
    const out = await call<{ passport: Passport; sharingConsent: boolean }>(h, 'passport.get', { patientId }, { session: pro, tenant: c.tenant });
    expect(out.sharingConsent).toBe(false);
    const p = out.passport;
    expect(p.entries).toHaveLength(1);
    expect(p.entries![0]!.signed).toBe(true);
    expect(p.entries![0]!.procedure).toBe('Preenchimento labial');
    const apps = p.entries![0]!.applications;
    expect(apps.map((a) => [a.productKind, a.lotCode])).toEqual([
      ['filler', 'AH-23F9'],
      ['hyaluronidase', 'HY-77'],
    ]);
    expect(apps[0]!.brand).toBe('Galderma');
    expect(apps[0]!.expiresOn).toBe(day(300));
    expect(p.products!.map((x) => x.lotCode).sort()).toEqual(['AH-23F9', 'HY-77']);
    expect(p.alerts).toEqual([{ kind: 'allergy', severity: 'critical', description: 'Alergia a lidocaína' }]);
    expect(p.patient.passportCode).toMatch(/^AF-\d{4}-HD$/);
    expect(p.summary).toMatchObject({ sessions: 1, lots: 2 });
    expect(await auditCount(h, { action: 'passport.get' })).toBeGreaterThan(0);
  });

  it('is denied to reception, to a professional without the patient, and across organizations', async () => {
    await expectCode(call(h, 'passport.get', { patientId }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'passport.get', { patientId }, { session: pro2, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'passport.get', { patientId }, { session: other.owner, tenant: other.tenant }), 'not_found');
    await expectCode(call(h, 'passport.links.list', { patientId }, { session: rec, tenant: c.tenant }), 'permission_denied');
  });
});

describe('staff share links', () => {
  it('need the patient’s consent and a reason; only the token’s hash is stored', async () => {
    const input = { patientId, sections: ['procedures', 'products', 'alerts'], hours: 48, recipientLabel: 'Dr. Paulo (outra clínica)', reason: 'Paciente pediu para enviar ao novo médico' };
    await expectCode(call(h, 'passport.links.create', input, { session: pro, tenant: c.tenant }), 'consent_required');
    await call(h, 'consents.record', { patientId, purpose: 'passport_sharing', textVersion: '2026-11' }, { session: c.owner, tenant: c.tenant });
    await expectCode(call(h, 'passport.links.create', { ...input, reason: undefined }, { session: pro, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'passport.links.create', { ...input, hours: PASSPORT_POLICY.defaults.maxLinkHours + 1 }, { session: pro, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'passport.links.create', input, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'passport.links.create', input, { session: pro2, tenant: c.tenant }), 'permission_denied');
    const made = await call<{ link: Link; url: string; qrSvg: string }>(h, 'passport.links.create', input, { session: pro, tenant: c.tenant });
    expect(made.link).toMatchObject({ status: 'active', createdVia: 'staff', createdByName: 'Dra. Helena', viewCount: 0, sections: ['procedures', 'products', 'alerts'] });
    expect(made.qrSvg).toContain('<svg');
    const token = tokenOf(made.url);
    expect(token).toHaveLength(43);
    const rows = await db((tx) => tx.execute<{ token_hash: Buffer; creation_reason: string }>(sql`select token_hash, creation_reason from passport_links where id = ${made.link.id}`));
    expect(rows.rows[0]!.token_hash.equals(createHash('sha256').update(token).digest())).toBe(true);
    expect(rows.rows[0]!.creation_reason).toBe(input.reason);
    expect(JSON.stringify(rows.rows)).not.toContain(token);
    // The link opens only the chosen sections.
    const opened = await publicOpen(token);
    expect(opened.preview).toMatchObject({ status: 'active', clinicName: 'Centro' });
    expect(opened.passport.entries).toHaveLength(1);
    expect(opened.passport.alerts).toHaveLength(1);
    expect(opened.passport.photos).toBeNull();
    // Revoked with a reason: it never opens again.
    await expectCode(call(h, 'passport.links.revoke', { linkId: made.link.id, reason: 'x' }, { session: pro, tenant: c.tenant }), 'validation_failed');
    const revoked = await call<Link>(h, 'passport.links.revoke', { linkId: made.link.id, reason: 'Enviado por engano' }, { session: pro, tenant: c.tenant });
    expect(revoked).toMatchObject({ status: 'revoked', revokedVia: 'staff', viewCount: 1 });
    await expectCode(publicOpen(token), 'link_revoked');
    await expectCode(call(h, 'passport.links.revoke', { linkId: made.link.id, reason: 'De novo, por engano' }, { session: pro, tenant: c.tenant }), 'link_revoked');
    expect((await call<{ status: string }>(h, 'passport.public.preview', { token }, { session: null })).status).toBe('revoked');
    // Another organization cannot see or revoke it.
    await expectCode(call(h, 'passport.links.revoke', { linkId: made.link.id, reason: 'Tentativa externa' }, { session: other.owner, tenant: other.tenant }), 'not_found');
    await expectCode(call(h, 'passport.links.views', { linkId: made.link.id }, { session: other.owner, tenant: other.tenant }), 'not_found');
  });
});

describe('organization rules', () => {
  it('limit the validity and can turn patient sharing off; only holders change them', async () => {
    await expectCode(call(h, 'passport.settings.update', { patientLinksEnabled: true, maxLinkHours: 24, defaultLinkHours: 24 }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'passport.settings.update', { patientLinksEnabled: true, maxLinkHours: 24, defaultLinkHours: 48 }, { session: c.owner, tenant: c.tenant }), 'validation_failed');
    await call(h, 'passport.settings.update', { patientLinksEnabled: true, maxLinkHours: 24, defaultLinkHours: 12 }, { session: c.owner, tenant: c.tenant });
    expect(await call(h, 'passport.settings.get', {}, { session: c.owner, tenant: c.tenant })).toMatchObject({ maxLinkHours: 24, defaultLinkHours: 12 });
    await expectCode(asPatient(h, patient, 'passport.portal.links.create', { patientId, sections: ['alerts'], hours: 25 }), 'validation_failed');
    await call(h, 'passport.settings.update', { patientLinksEnabled: false, maxLinkHours: 24, defaultLinkHours: 12 }, { session: c.owner, tenant: c.tenant });
    await expectCode(asPatient(h, patient, 'passport.portal.links.create', { patientId, sections: ['alerts'], hours: 2 }), 'invalid_state');
    // Staff may still create one (with the consent and a reason).
    const staffLink = await call<{ link: Link }>(h, 'passport.links.create', { patientId, sections: ['alerts'], hours: 2, reason: 'Encaminhamento ao alergista' }, { session: pro, tenant: c.tenant });
    await call(h, 'passport.links.revoke', { linkId: staffLink.link.id, reason: 'Encaminhamento cancelado' }, { session: pro, tenant: c.tenant });
    await call(h, 'passport.settings.update', { ...PASSPORT_POLICY.defaults }, { session: c.owner, tenant: c.tenant });
    expect(await auditCount(h, { action: 'passport.settings.update', outcome: 'success' })).toBe(3);
  });
});

describe('patient share links (portal)', () => {
  let linkId: string;
  let token: string;

  it('the patient shares chosen sections; the act records the consent once', async () => {
    const made = await asPatient<{ link: Link; url: string }>(h, patient, 'passport.portal.links.create', { patientId, sections: ['procedures'], hours: 24, recipientLabel: 'Dra. Bia' });
    linkId = made.link.id;
    token = tokenOf(made.url);
    expect(made.link).toMatchObject({ createdVia: 'portal', createdByName: null, sections: ['procedures'] });
    const consents = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int n from patient_consents where patient_id = ${patientId} and purpose = 'passport_sharing' and revoked_at is null`));
    expect(consents.rows[0]!.n).toBe(1);
    const list = await asPatient<{ items: Link[] }>(h, patient, 'passport.portal.links.list', { patientId, status: 'active' });
    expect(list.items.map((l) => l.id)).toEqual([linkId]);
    // The clinic sees the patient's links too.
    expect((await call<{ items: Link[] }>(h, 'passport.links.list', { patientId }, { session: pro, tenant: c.tenant })).items.map((l) => l.id)).toContain(linkId);
  });

  it('the preview shows no health data; every opening is recorded and the patient hears about the first one', async () => {
    const preview = await portalCall<Record<string, unknown>>(h, 'passport.public.preview', { token }, { principal: null });
    expect(Object.keys(preview).filter((k) => k !== '__effects').sort()).toEqual(['clinicName', 'codeLockedUntil', 'expiresAt', 'organizationName', 'recipientLabel', 'requiresCode', 'sections', 'status', 'timeZone']);
    expect(preview.timeZone).toBe('America/Sao_Paulo');
    expect((await asPatient<{ items: Link[] }>(h, patient, 'passport.portal.links.list', { patientId })).items.find((l) => l.id === linkId)!.viewCount).toBe(0);
    const first = await publicOpen(token);
    expect(first.passport.entries).toHaveLength(1);
    expect(first.passport.products).toBeNull();
    expect(first.passport.alerts).toBeNull();
    await publicOpen(token);
    const views = await asPatient<{ items: { viewer: string; device: string }[] }>(h, patient, 'passport.portal.links.views', { patientId, linkId });
    expect(views.items).toHaveLength(2);
    expect(views.items[0]!.device).not.toBe('');
    const stored = await db((tx) => tx.execute<{ ip_hash: Buffer | null }>(sql`select ip_hash from passport_views where link_id = ${linkId}`));
    expect(stored.rows.every((r) => r.ip_hash && r.ip_hash.length === 16)).toBe(true);
    const notes = await db((tx) => tx.execute<{ category: string; link: string }>(sql`select category, link from portal_notifications where source_type = 'passport_link_viewed' and source_id = ${linkId}`));
    expect(notes.rows).toEqual([{ category: 'portal.privacy', link: `/passaporte?link=${linkId}` }]);
    expect(await auditCount(h, { action: 'passport.public.open' })).toBeGreaterThanOrEqual(2);
  });

  it('a patient reaches only their own links', async () => {
    const pp2 = await portalPatient(h, c, { name: 'Bruno Lima', email: 'bruno@passport.test' });
    const bruno = await invitedAndSignedIn(h, c, pp2);
    await expectCode(asPatient(h, bruno, 'passport.portal.links.views', { patientId: pp2.patientId, linkId }), 'not_found');
    await expectCode(asPatient(h, bruno, 'passport.portal.links.revoke', { patientId: pp2.patientId, linkId }), 'not_found');
    await expectCode(asPatient(h, bruno, 'passport.portal.links.list', { patientId }), 'not_found');
    await expectCode(asPatient(h, bruno, 'passport.portal.get', { patientId }), 'not_found');
    await expectCode(portalCall(h, 'passport.portal.get', { patientId }, { principal: null }), 'unauthenticated');
  });

  it('expires on time and the patient can revoke', async () => {
    h.advance(25 * 3_600_000);
    await expectCode(publicOpen(token), 'link_expired');
    expect((await portalCall<{ status: string }>(h, 'passport.public.preview', { token }, { principal: null })).status).toBe('expired');
    const made = await asPatient<{ link: Link; url: string }>(h, patient, 'passport.portal.links.create', { patientId, sections: ['alerts'], hours: 1 });
    const revoked = await asPatient<Link>(h, patient, 'passport.portal.links.revoke', { patientId, linkId: made.link.id });
    expect(revoked).toMatchObject({ status: 'revoked', revokedVia: 'portal' });
    await expectCode(publicOpen(tokenOf(made.url)), 'link_revoked');
  });

  it('an access code is required, wrong codes lock the entry, the right code opens', async () => {
    await expectCode(asPatient(h, patient, 'passport.portal.links.create', { patientId, sections: ['alerts'], hours: 2, accessCode: '12' }), 'validation_failed');
    const made = await asPatient<{ link: Link; url: string }>(h, patient, 'passport.portal.links.create', { patientId, sections: ['alerts'], hours: 2, accessCode: 'ab-12 cd' });
    expect(made.link.hasAccessCode).toBe(true);
    const t = tokenOf(made.url);
    expect((await portalCall<{ requiresCode: boolean }>(h, 'passport.public.preview', { token: t }, { principal: null })).requiresCode).toBe(true);
    await expectCode(publicOpen(t), 'otp_invalid');
    for (let i = 1; i < PASSPORT_POLICY.code.maxFailures; i++) await expectCode(publicOpen(t, { code: 'WRONG1' }), 'otp_invalid');
    await expectCode(publicOpen(t, { code: 'WRONG1' }), 'rate_limited');
    // Locked: even the right code waits.
    await expectCode(publicOpen(t, { code: 'AB12CD' }), 'rate_limited');
    h.advance(PASSPORT_POLICY.code.lockMs + 1_000);
    const ok = await publicOpen(t, { code: 'ab12cd' });
    expect(ok.passport.alerts).toHaveLength(1);
    expect(ok.passport.entries).toBeNull();
  });

  it('rejects malformed and unknown tokens', async () => {
    await expectCode(portalCall(h, 'passport.public.preview', { token: 'short' }, { principal: null }), 'not_found');
    await expectCode(publicOpen('A'.repeat(43)), 'not_found');
  });
});
