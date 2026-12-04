import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { proposalEffects } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, makeFounder, type Harness, type Session } from './harness';

let h: Harness;
let c: ClinicFixture;
let other: ClinicFixture;
let pro: Session;
let rec: Session;
let fin: Session;

type Patient = { id: string; recordNumber: number; displayName: string; fullName: string; subjectRef: string; contacts: { id: string; kind: string; value: string | null; hint: string | null }[]; documents: { id: string; type: string; value: string | null }[]; alerts: { id: string }[]; consents: unknown[]; address: unknown };
type Lot = { id: string; code: string; remaining: { value: number; unit: string }; packages: number; expiresAt: string; status: string; expired: boolean };
type Record = { id: string; recordId: string; status: string; applications: { lotCode: string | null; quantity: number; unit: string; regionId: string }[]; amendments: unknown[]; contentHash: string | null };

/** A date `offset` days from today, in the clinic’s time zone (lot expiry is checked against the local date). */
const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + offset * 86_400_000));
const uuid = () => crypto.randomUUID();

beforeAll(async () => {
  h = await createHarness('clinical');
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder, clinics: ['Centro', 'Sul'] });
  other = await clinicFixture(h, { founder });
  pro = await c.member('professional', 'pro@clinical.test', 'Dra. Paula');
  rec = await c.member('reception', 'rec@clinical.test', 'Rita');
  fin = await c.member('finance', 'fin@clinical.test', 'Fábio');
});
afterAll(() => h.close());

describe('patients (encrypted, searchable, country-aware)', () => {
  let helena: Patient;
  it('registers with an encrypted name, CPF, phone and address; numbers per organization', async () => {
    helena = await call<Patient>(
      h,
      'patients.create',
      {
        fullName: 'Helena Duarte Ribeiro',
        birthDate: '1984-05-12',
        socialName: 'Helena Duarte',
        documents: [{ country: 'BR', type: 'cpf', value: '529.982.247-25' }],
        contacts: [{ kind: 'phone', value: '(11) 98765-4321', isPrimary: true, whatsapp: true }, { kind: 'email', value: 'helena@example.com' }],
        address: { line1: 'Rua Augusta, 100', city: 'São Paulo', region: 'SP', postalCode: '01305000', country: 'BR' },
      },
      { session: rec, tenant: c.tenant },
    );
    expect(helena).toMatchObject({ recordNumber: 1, displayName: 'Helena Duarte', fullName: 'Helena Duarte Ribeiro' });
    expect(helena.contacts.find((x) => x.kind === 'phone')).toMatchObject({ value: '+5511987654321', hint: '•••• 4321' });
    expect(helena.documents[0]).toMatchObject({ type: 'br.cpf', value: '529.982.247-25' });
    expect(helena.address).toMatchObject({ region: 'SP', postalCode: '01305-000' });
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: string; b: string | null }>(sql`select full_name_ciphertext n, birth_date_ciphertext b from patients where id = ${helena.id}`));
    expect(raw.rows[0]?.n).toMatch(/^v1\./);
    expect(raw.rows[0]?.n).not.toContain('Helena');
    const second = await call<Patient>(h, 'patients.create', { fullName: 'Ana Lima' }, { session: rec, tenant: c.tenant });
    expect(second.recordNumber).toBe(2);
    expect((await call<Patient>(h, 'patients.create', { fullName: 'Ana Lima' }, { session: other.owner, tenant: other.tenant })).recordNumber).toBe(1);
    // Same CPF twice in an organization is refused; invalid ones too.
    await expectCode(call(h, 'patients.create', { fullName: 'Outra', documents: [{ country: 'BR', type: 'br.cpf', value: '52998224725' }] }, { session: rec, tenant: c.tenant }), 'already_exists');
    await expectCode(call(h, 'patients.create', { fullName: 'Outra', documents: [{ country: 'BR', type: 'cpf', value: '111.111.111-11' }] }, { session: rec, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'patients.create', { fullName: 'Outra', contacts: [{ kind: 'phone', value: '123' }] }, { session: rec, tenant: c.tenant }), 'validation_failed');
    // A Portuguese patient: NIF and a +351 number, read in the patient's country.
    const pt = await call<Patient>(h, 'patients.create', { fullName: 'João Sousa', country: 'PT', documents: [{ country: 'PT', type: 'pt.nif', value: '123456789' }], contacts: [{ kind: 'phone', value: '912 345 678' }] }, { session: rec, tenant: c.tenant });
    expect(pt.contacts[0]?.value).toBe('+351912345678');
  });

  it('searches by name prefixes, phone and document through blind indexes only', async () => {
    const search = async (q: { [k: string]: string }, s = rec) => (await call<{ items: { id: string; displayName: string }[] }>(h, 'patients.list', q, { session: s, tenant: c.tenant })).items.map((i) => i.displayName);
    expect(await search({ q: 'hel dua' })).toEqual(['Helena Duarte']);
    expect(await search({ q: 'Ribeiro' })).toEqual(['Helena Duarte']);
    expect(await search({ q: 'ane' })).toEqual([]);
    expect(await search({ q: 'x' })).toEqual([]);
    expect(await search({ phone: '11 98765-4321' })).toEqual(['Helena Duarte']);
    expect(await search({ email: 'HELENA@example.com' })).toEqual(['Helena Duarte']);
    expect(await search({ document: '52998224725' })).toEqual(['Helena Duarte']);
    expect(await search({ document: '123' })).toEqual([]);
    expect((await call<{ items: unknown[] }>(h, 'patients.list', { q: 'hel' }, { session: other.owner, tenant: other.tenant })).items).toEqual([]);
    // Finance has no patient access at all.
    await expectCode(call(h, 'patients.list', {}, { session: fin, tenant: c.tenant }), 'permission_denied');
    const page = await call<{ items: unknown[]; nextCursor: string | null }>(h, 'patients.list', { limit: 2 }, { session: rec, tenant: c.tenant });
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
  });

  it('corrections update the search terms; archive and restore; other organizations never see it', async () => {
    const p = await call<Patient>(h, 'patients.update', { patientId: helena.id, fullName: 'Helena Duarte Costa', socialName: null, occupation: 'Arquiteta' }, { session: rec, tenant: c.tenant });
    expect(p.displayName).toBe('Helena Duarte Costa');
    expect((await call<{ items: unknown[] }>(h, 'patients.list', { q: 'costa' }, { session: rec, tenant: c.tenant })).items).toHaveLength(1);
    expect((await call<{ items: unknown[] }>(h, 'patients.list', { q: 'ribeiro' }, { session: rec, tenant: c.tenant })).items).toHaveLength(0);
    await expectCode(call(h, 'patients.get', { patientId: helena.id }, { session: other.owner, tenant: other.tenant }), 'not_found');
    await expectCode(call(h, 'patients.archive', { patientId: helena.id, reason: 'teste' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await call(h, 'patients.archive', { patientId: helena.id, reason: 'duplicado por engano' }, { session: c.owner, tenant: c.tenant });
    expect((await call<{ items: unknown[] }>(h, 'patients.list', { q: 'helena' }, { session: rec, tenant: c.tenant })).items).toHaveLength(0);
    expect((await call<{ items: unknown[] }>(h, 'patients.list', { q: 'helena', archived: true }, { session: rec, tenant: c.tenant })).items).toHaveLength(1);
    await call(h, 'patients.restore', { patientId: helena.id }, { session: c.owner, tenant: c.tenant });
    await expectCode(call(h, 'patients.restore', { patientId: helena.id }, { session: c.owner, tenant: c.tenant }), 'invalid_state');
    const withContact = await call<Patient>(h, 'patients.contacts.add', { patientId: helena.id, kind: 'phone', value: '+55 21 99876-5432', isPrimary: true }, { session: rec, tenant: c.tenant });
    expect(withContact.contacts.filter((x) => x.kind === 'phone')).toHaveLength(2);
    const removed = await call<Patient>(h, 'patients.contacts.remove', { patientId: helena.id, contactId: withContact.contacts[0]!.id, reason: 'número antigo' }, { session: rec, tenant: c.tenant });
    expect(removed.contacts).toHaveLength(withContact.contacts.length - 1);
    const doc = await call<Patient>(h, 'patients.documents.add', { patientId: helena.id, country: 'BR', type: 'br.rg', value: '12.345.678-9' }, { session: rec, tenant: c.tenant });
    await call(h, 'patients.documents.remove', { patientId: helena.id, documentId: doc.documents.find((d) => d.type === 'br.rg')!.id, reason: 'errado' }, { session: rec, tenant: c.tenant });
    expect(await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select count(*)::int n from audit_events where action = 'patients.get'`))).toBeTruthy();
  });
});

describe('consents and alerts', () => {
  let patientId: string;
  beforeAll(async () => {
    patientId = (await call<Patient>(h, 'patients.create', { fullName: 'Marta Alves' }, { session: rec, tenant: c.tenant })).id;
  });
  it('records consent as the iPhone app does, lists and revokes it', async () => {
    const consent = await call<{ id: string; purpose: string; grantedAt: string; revokedAt: string | null; recordedBy: string }>(h, 'consents.record', { patientId, purpose: 'face_capture', sessionId: null, textVersion: '2026-11' }, { session: pro, tenant: c.tenant });
    expect(consent).toMatchObject({ purpose: 'face_capture', revokedAt: null, recordedBy: pro.userId });
    await expectCode(call(h, 'consents.record', { patientId, purpose: 'nope', textVersion: '1' }, { session: pro, tenant: c.tenant }), 'validation_failed');
    // A scan upload now passes the consent check.
    await call(h, 'uploads.create', { kind: 'scan_package', patientId, contentType: 'application/vnd.afscan+zip', byteSize: 1000, sha256: 'a'.repeat(64) }, { session: pro, tenant: c.tenant });
    const revoked = await call<{ revokedAt: string | null }>(h, 'consents.revoke', { patientId, consentId: consent.id, reason: 'paciente pediu' }, { session: pro, tenant: c.tenant });
    expect(revoked.revokedAt).not.toBeNull();
    await expectCode(call(h, 'uploads.create', { kind: 'scan_package', patientId, contentType: 'application/vnd.afscan+zip', byteSize: 1000, sha256: 'a'.repeat(64) }, { session: pro, tenant: c.tenant }), 'consent_required');
    expect((await call<{ items: unknown[] }>(h, 'consents.list', { patientId }, { session: rec, tenant: c.tenant })).items).toHaveLength(1);
  });
  it('alerts are encrypted and shown with the patient', async () => {
    const a = await call<{ id: string; description: string }>(h, 'patients.alerts.create', { patientId, kind: 'allergy', severity: 'critical', description: 'Alergia a lidocaína', blocks: ['lidocaine'] }, { session: pro, tenant: c.tenant });
    expect(a.description).toBe('Alergia a lidocaína');
    await expectCode(call(h, 'patients.alerts.create', { patientId, kind: 'allergy', description: 'x y' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    const p = await call<Patient & { criticalAlert: boolean }>(h, 'patients.get', { patientId }, { session: rec, tenant: c.tenant });
    expect(p.criticalAlert).toBe(true);
    await call(h, 'patients.alerts.update', { patientId, alertId: a.id, active: false }, { session: pro, tenant: c.tenant });
    expect((await call<{ items: unknown[] }>(h, 'patients.alerts.list', { patientId }, { session: rec, tenant: c.tenant })).items).toHaveLength(0);
  });
});

describe('products, lots and stock (FEFO, by lot)', () => {
  let toxin: { id: string };
  let hyal: { id: string };
  it('receives lots, lists them for the iPhone in FEFO order, transfers between units', async () => {
    toxin = await call(h, 'stock.products.create', { kind: 'toxin', name: 'Toxina A 100U', stockUnit: 'U', quantityPerPackage: 100, substances: ['botulinum_toxin'] }, { session: c.owner, tenant: c.tenant });
    hyal = await call(h, 'stock.products.create', { kind: 'hyaluronidase', name: 'Hialuronidase 2000 UTR', stockUnit: 'vial', quantityPerPackage: 1 }, { session: c.owner, tenant: c.tenant });
    await expectCode(call(h, 'stock.products.create', { kind: 'toxin', name: 'X', stockUnit: 'U', quantityPerPackage: 100 }, { session: pro, tenant: c.tenant }), 'permission_denied');
    const loc = await call<{ id: string }>(h, 'stock.locations.create', { name: 'Geladeira 1', refrigerated: true }, { session: c.owner, tenant: c.tenant });
    const late = await call<Lot>(h, 'stock.lots.receive', { productId: toxin.id, code: 'AB-1234', expiresOn: day(400), packages: 2, locationId: loc.id, unitCost: { amountCents: 89000, currency: 'BRL' } }, { session: rec, tenant: c.tenant });
    expect(late).toMatchObject({ remaining: { value: 200, unit: 'U' }, packages: 2, status: 'active', expired: false });
    const early = await call<Lot>(h, 'stock.lots.receive', { productId: toxin.id, code: 'CD5678', expiresOn: day(30), packages: 1 }, { session: rec, tenant: c.tenant });
    expect(early).toMatchObject({ code: 'CD5678' });
    // Receiving the same lot again adds to it.
    expect((await call<Lot>(h, 'stock.lots.receive', { productId: toxin.id, code: 'ab 1234', expiresOn: day(400), packages: 1 }, { session: rec, tenant: c.tenant })).remaining.value).toBe(300);
    await expectCode(call(h, 'stock.lots.receive', { productId: toxin.id, code: 'AB1234', expiresOn: day(300), packages: 1 }, { session: rec, tenant: c.tenant }), 'conflict');
    await expectCode(call(h, 'stock.lots.receive', { productId: toxin.id, code: 'OLD1', expiresOn: day(-1), packages: 1 }, { session: rec, tenant: c.tenant }), 'lot_expired');
    await call(h, 'stock.lots.receive', { productId: hyal.id, code: 'HY-01', expiresOn: day(200), packages: 3 }, { session: rec, tenant: c.tenant });
    const ios = await call<{ items: Lot[] }>(h, 'stock.lots.list', { clinicId: c.clinicId, inStock: true, productKind: 'toxin', limit: 100 }, { session: pro, tenant: c.tenant });
    expect(ios.items.map((l) => l.code)).toEqual(['CD5678', 'AB-1234']);
    expect(Object.keys(ios.items[0]!).sort()).toEqual(['code', 'expiresAt', 'id', 'location', 'packages', 'productId', 'productKind', 'productName', 'remaining']);
    await expectCode(call(h, 'stock.lots.list', { clinicId: c.clinicIds[1], inStock: true }, { session: pro, tenant: c.tenant }), 'tenant_invalid');
    const moved = await call<{ from: Lot; to: Lot }>(h, 'stock.lots.transfer', { lotId: late.id, toClinicId: c.clinicIds[1], packages: 1, reason: 'reforço na unidade Sul' }, { session: c.owner, tenant: c.tenant });
    expect([moved.from.remaining.value, moved.to.remaining.value]).toEqual([200, 100]);
    const detail = await call<{ movements: { kind: string }[] }>(h, 'stock.lots.get', { lotId: late.id }, { session: rec, tenant: c.tenant });
    expect(detail.movements.map((m) => m.kind)).toEqual(['transfer_out', 'receipt', 'receipt']);
    await expectCode(call(h, 'stock.lots.adjust', { lotId: early.id, kind: 'discard', quantity: -10, reason: 'frasco quebrado' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    const discarded = await call<Lot>(h, 'stock.lots.adjust', { lotId: early.id, kind: 'discard', quantity: -100, reason: 'frasco quebrado' }, { session: c.owner, tenant: c.tenant });
    expect(discarded).toMatchObject({ status: 'discarded', remaining: { value: 0 } });
    await expectCode(call(h, 'stock.lots.adjust', { lotId: early.id, kind: 'adjustment', quantity: -1, reason: 'contagem' }, { session: c.owner, tenant: c.tenant }), 'insufficient_stock');
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update stock_movements set quantity = 0 where lot_id = ${early.id}`).then(() => 'changed', (e: Error & { cause?: Error }) => (e.cause ?? e).message));
    expect(raw).toMatch(/append-only/);
  });

  describe('sessions and records', () => {
    let patientId: string;
    let sessionId: string;
    let record: Record;
    beforeAll(async () => {
      patientId = (await call<Patient>(h, 'patients.create', { fullName: 'Carla Mendes', responsibleProfessionalId: pro.userId }, { session: rec, tenant: c.tenant })).id;
    });

    it('a professional opens the day’s session; the iPhone lists it by local day', async () => {
      const s = await call<{ id: string; number: number; patient: { displayName: string; subjectRef: string } }>(h, 'sessions.create', { patientId, startsAt: new Date().toISOString(), procedureSummary: 'Toxina · terço superior' }, { session: pro, tenant: c.tenant });
      sessionId = s.id;
      expect(s.number).toBe(1);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
      const list = await call<{ items: { id: string; professionalName: string | null }[] }>(h, 'agenda.sessions.list', { clinicId: c.clinicId, date: today }, { session: pro, tenant: c.tenant });
      expect(list.items.map((i) => i.id)).toContain(sessionId);
      expect(list.items[0]?.professionalName).toBe('Dra. Paula');
      const got = await call<{ patient: { displayName: string } }>(h, 'sessions.get', { sessionId }, { session: pro, tenant: c.tenant });
      expect(got.patient.displayName).toBe('Carla Mendes');
      await call(h, 'sessions.checklist.update', { sessionId, phase: 'before', items: [{ key: 'consent_signed', done: true }, { key: 'photos_taken', done: false }] }, { session: pro, tenant: c.tenant });
      const started = await call<{ status: string; checklist: { before: { done: number; total: number } } }>(h, 'sessions.status', { sessionId, status: 'in_progress' }, { session: pro, tenant: c.tenant });
      expect(started.status).toBe('in_progress');
      expect(started.checklist.before).toEqual({ done: 1, total: 2 });
      await expectCode(call(h, 'sessions.status', { sessionId, status: 'no_show' }, { session: pro, tenant: c.tenant }), 'invalid_state');
    });

    it('records.create takes the iPhone draft, deducts stock by lot and refuses untraceable products', async () => {
      const draft = {
        sessionId,
        transcript: 'Toxina, 8 unidades na glabela, lote ab 12 34. Sem intercorrências. Retorno em 15 dias.',
        applications: [
          { id: uuid(), productKind: 'toxin', region: { id: 'glabella', side: 'midline' }, quantity: { value: 8, unit: 'U' }, lot: { code: 'ab 12 34' } },
          { id: uuid(), productKind: 'toxin', region: { id: 'crows_feet', side: 'bilateral' }, quantity: { value: 12, unit: 'U' }, lot: { code: 'AB1234' }, technique: 'micropontos' },
        ],
        intercurrences: [],
        returnInDays: 15,
        unparsedFragments: [],
        warnings: [],
      };
      expect(proposalEffects('records.create', draft, 'pt-BR')).toEqual(['Estoque −20 U', 'Passaporte atualizado']);
      record = await call<Record>(h, 'records.create', draft, { session: pro, tenant: c.tenant });
      expect(record.recordId).toBe(record.id);
      expect(record.applications.map((a) => [a.lotCode, a.quantity, a.regionId])).toEqual([
        ['AB-1234', 8, 'glabella'],
        ['AB-1234', 12, 'crows_feet'],
      ]);
      const lots = await call<{ items: Lot[] }>(h, 'stock.lots.list', { clinicId: c.clinicId, inStock: true, productKind: 'toxin' }, { session: pro, tenant: c.tenant });
      expect(lots.items.find((l) => l.code === 'AB-1234')).toMatchObject({ remaining: { value: 180 }, packages: 1 });
      const hy = { ...draft, applications: [{ id: uuid(), productKind: 'hyaluronidase', region: { id: 'lips', side: 'midline' }, quantity: { value: 1, unit: 'vial' } }] };
      await expectCode(call(h, 'records.create', hy, { session: pro, tenant: c.tenant }), 'validation_failed');
      await expectCode(call(h, 'records.create', { ...draft, applications: [{ ...draft.applications[0], lot: { code: 'NOPE' } }] }, { session: pro, tenant: c.tenant }), 'validation_failed');
      await expectCode(call(h, 'records.create', { ...draft, applications: [{ ...draft.applications[0], quantity: { value: 500, unit: 'U' } }] }, { session: pro, tenant: c.tenant }), 'insufficient_stock');
      await expectCode(call(h, 'records.create', { ...draft, applications: [], transcript: '', intercurrences: null }, { session: pro, tenant: c.tenant }), 'validation_failed');
      await expectCode(call(h, 'records.create', draft, { session: rec, tenant: c.tenant }), 'permission_denied');
    });

    it('a contraindication blocks the record until acknowledged', async () => {
      const alert = await call<{ id: string }>(h, 'patients.alerts.create', { patientId, kind: 'contraindication', severity: 'high', description: 'Miastenia', blocks: ['botulinum_toxin'] }, { session: pro, tenant: c.tenant });
      const draft = { sessionId, transcript: '', applications: [{ id: uuid(), productKind: 'toxin', region: { id: 'forehead', side: 'midline' }, quantity: { value: 4, unit: 'U' }, lot: { code: 'AB1234' } }], unparsedFragments: [], warnings: [] };
      const err = await expectCode(call(h, 'records.create', draft, { session: pro, tenant: c.tenant }), 'acknowledgement_required');
      expect(JSON.stringify(err.details)).toContain('Miastenia');
      await call(h, 'records.create', { ...draft, acknowledgedAlertIds: [alert.id] }, { session: pro, tenant: c.tenant });
      await call(h, 'patients.alerts.update', { patientId, alertId: alert.id, active: false }, { session: pro, tenant: c.tenant });
    });

    it('drafts can be edited (stock follows); a signed record never changes, only amendments', async () => {
      const edited = await call<Record>(h, 'records.update', { recordId: record.id, notes: 'Paciente tranquila', applications: [{ id: uuid(), productKind: 'toxin', region: { id: 'glabella', side: 'midline' }, quantity: { value: 10, unit: 'U' }, lot: { code: 'AB1234' } }] }, { session: pro, tenant: c.tenant });
      expect(edited.applications).toHaveLength(1);
      const lot = (await call<{ items: Lot[] }>(h, 'stock.lots.list', { clinicId: c.clinicId, inStock: true, productKind: 'toxin' }, { session: pro, tenant: c.tenant })).items.find((l) => l.code === 'AB-1234')!;
      expect(lot.remaining.value).toBe(186); // 200 − 4 (other record) − 10
      await stepUpFor(pro);
      const signed = await call<Record>(h, 'records.sign', { recordId: record.id }, { session: pro, tenant: c.tenant });
      expect(signed.status).toBe('signed');
      expect(signed.contentHash).toMatch(/^[0-9a-f]{64}$/);
      await expectCode(call(h, 'records.update', { recordId: record.id, notes: 'mudança' }, { session: pro, tenant: c.tenant }), 'record_signed');
      await expectCode(call(h, 'records.sign', { recordId: record.id }, { session: pro, tenant: c.tenant }), 'record_signed');
      const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update clinical_records set content_ciphertext = 'x' where id = ${record.id}`).then(() => 'changed', (e: Error & { cause?: Error }) => (e.cause ?? e).message));
      expect(raw).toMatch(/signed records cannot be changed/);
      const amended = await call<Record>(h, 'records.amend', { recordId: record.id, reason: 'Correção da região', text: 'A aplicação foi também no prócero.' }, { session: pro, tenant: c.tenant });
      expect(amended.amendments).toHaveLength(1);
      const byPatient = await call<{ items: Record[] }>(h, 'records.by_patient', { patientId }, { session: pro, tenant: c.tenant });
      expect(byPatient.items.length).toBeGreaterThanOrEqual(2);
    });

    it('the AI proposes a record (from dictation); it exists only after the professional confirms', async () => {
      const draft = { sessionId, transcript: '4 U na testa, lote AB1234', applications: [{ id: uuid(), productKind: 'toxin', region: { id: 'forehead', side: 'midline' }, quantity: { value: 4, unit: 'U' }, lot: { code: 'AB1234' } }], unparsedFragments: [], warnings: [] };
      const p = await call<{ id: string; status: string }>(h, 'ai.proposal.create', { actionId: 'records.create', input: draft, rationale: 'Ditado estruturado na sessão.' }, { session: pro, tenant: c.tenant });
      const before = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int n from clinical_records where patient_id = ${patientId}`));
      const confirmed = await call<{ status: string; result: { recordId: string; status: string } }>(h, 'ai.proposal.confirm', { proposalId: p.id }, { session: pro, tenant: c.tenant });
      expect(confirmed.status).toBe('executed');
      expect(confirmed.result.recordId).toMatch(/^[0-9a-f-]{36}$/);
      const after = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ n: number; src: string }>(sql`select count(*)::int n from clinical_records where patient_id = ${patientId}`));
      expect(after.rows[0]!.n).toBe(before.rows[0]!.n + 1);
    });

    it('completing the session sets the patient’s last visit', async () => {
      await call(h, 'sessions.status', { sessionId, status: 'completed' }, { session: pro, tenant: c.tenant });
      expect((await call<{ lastVisitAt: string | null }>(h, 'patients.get', { patientId }, { session: rec, tenant: c.tenant })).lastVisitAt).not.toBeNull();
      expect((await call<{ items: unknown[] }>(h, 'sessions.by_patient', { patientId }, { session: rec, tenant: c.tenant })).items).toHaveLength(1);
    });
  });
});

describe('standardized photos', () => {
  it('needs photo consent, links the uploaded file and serves signed URLs; before/after pairs', async () => {
    const patientId = (await call<Patient>(h, 'patients.create', { fullName: 'Bruna Faria' }, { session: rec, tenant: c.tenant })).id;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(200)]);
    const sha = createHash('sha256').update(png).digest('hex');
    const start = { kind: 'patient_photo', patientId, contentType: 'image/png', byteSize: png.length, sha256: sha };
    await expectCode(call(h, 'uploads.create', start, { session: pro, tenant: c.tenant }), 'consent_required');
    await call(h, 'consents.record', { patientId, purpose: 'photo_capture', textVersion: '2026-11' }, { session: pro, tenant: c.tenant });
    const s1 = await call<{ id: string }>(h, 'sessions.create', { patientId, startsAt: new Date(Date.now() - 30 * 86_400_000).toISOString() }, { session: pro, tenant: c.tenant });
    const s2 = await call<{ id: string }>(h, 'sessions.create', { patientId, startsAt: new Date().toISOString() }, { session: pro, tenant: c.tenant });
    const objects: string[] = [];
    for (let i = 0; i < 2; i++) {
      const u = await call<{ uploadId: string }>(h, 'uploads.create', start, { session: pro, tenant: c.tenant });
      const part = await call<{ partNumber: number; etag: string; sha256: string }>(h, 'uploads.parts.put', { uploadId: u.uploadId, partNumber: 1, sha256: sha }, { session: pro, tenant: c.tenant, rawBody: png });
      const done = await call<{ objectId: string }>(h, 'uploads.complete', { uploadId: u.uploadId, parts: [part] }, { session: pro, tenant: c.tenant });
      objects.push(done.objectId);
    }
    // Not listed until the scan made it available.
    const created = await call<{ id: string; status: string; url: string }>(h, 'patients.photos.create', { patientId, objectId: objects[0], angle: 'front', sessionId: s1.id }, { session: pro, tenant: c.tenant });
    expect(created.status).toBe('processing');
    expect((await call<{ items: unknown[] }>(h, 'patients.photos.list', { patientId, kind: 'standardized' }, { session: pro, tenant: c.tenant })).items).toHaveLength(0);
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update stored_objects set status = 'available', content_type = 'image/png', dek_ciphertext = 'test', iv = decode('00', 'hex'), auth_tag = decode('00', 'hex') where id in (${objects[0]}, ${objects[1]})`));
    await call(h, 'patients.photos.create', { patientId, objectId: objects[1], angle: 'front', sessionId: s2.id }, { session: pro, tenant: c.tenant });
    const list = await call<{ items: { url: string; angle: string; urlExpiresAt: string }[] }>(h, 'patients.photos.list', { patientId, kind: 'standardized', limit: 30 }, { session: pro, tenant: c.tenant });
    expect(list.items).toHaveLength(2);
    expect(list.items[0]?.url).toMatch(/^http:\/\/localhost:3000\/v1\/files\/[0-9a-f-]+\/content\?v=original&exp=\d+&sig=/);
    const cmp = await call<{ pairs: { angle: string; before: unknown; after: unknown }[] }>(h, 'patients.photos.compare', { patientId, beforeSessionId: s1.id, afterSessionId: s2.id }, { session: pro, tenant: c.tenant });
    expect(cmp.pairs).toHaveLength(1);
    expect(cmp.pairs[0]).toMatchObject({ angle: 'front' });
    await expectCode(call(h, 'patients.photos.create', { patientId, objectId: objects[0], angle: 'front' }, { session: pro, tenant: c.tenant }), 'already_exists');
    await expectCode(call(h, 'patients.photos.list', { patientId }, { session: fin, tenant: c.tenant }), 'permission_denied');
  });
});

describe('Beauty Plan drafts', () => {
  it('drafts with goals, steps, dates and the investment in the organization’s currency', async () => {
    const patientId = (await call<Patient>(h, 'patients.create', { fullName: 'Paula Rocha' }, { session: rec, tenant: c.tenant })).id;
    const proc = await call<{ id: string }>(h, 'procedures.create', { name: 'Toxina terço superior', category: 'toxin', durationMinutes: 45, price: { amountCents: 150000, currency: 'BRL' } }, { session: c.owner, tenant: c.tenant });
    const plan = await call<{ id: string; total: { amountCents: number; currency: string }; investment: { amountCents: number }; items: unknown[]; status: string }>(
      h,
      'beauty_plans.create',
      {
        patientId,
        title: 'Seu plano de harmonização',
        goals: [{ title: 'Suavizar linhas de expressão' }],
        items: [
          { title: 'Toxina terço superior', procedureId: proc.id, productKind: 'toxin', regionIds: ['glabella', 'forehead'], plannedFor: day(7), priceCents: 150000 },
          { title: 'Preenchimento labial', productKind: 'filler', regionIds: ['lips'], quantity: 1, unit: 'ml', plannedFor: day(30), priceCents: 220000 },
        ],
        discountCents: 20000,
        validUntil: day(30),
      },
      { session: pro, tenant: c.tenant },
    );
    expect(plan).toMatchObject({ status: 'draft', total: { amountCents: 370000, currency: 'BRL' }, investment: { amountCents: 350000 } });
    await expectCode(call(h, 'beauty_plans.create', { patientId, title: 'x', items: [{ title: 'a', priceCents: 100 }], discountCents: 200 }, { session: pro, tenant: c.tenant }), 'validation_failed');
    const updated = await call<{ items: unknown[]; version: number }>(h, 'beauty_plans.update', { planId: plan.id, title: 'Plano', items: [{ title: 'Só toxina', priceCents: 150000 }] }, { session: pro, tenant: c.tenant });
    expect(updated).toMatchObject({ version: 2 });
    expect(updated.items).toHaveLength(1);
    expect((await call<{ items: unknown[] }>(h, 'beauty_plans.by_patient', { patientId }, { session: rec, tenant: c.tenant })).items).toHaveLength(1);
    await expectCode(call(h, 'beauty_plans.update', { planId: plan.id, title: 'x' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    const cancelled = await call<{ status: string }>(h, 'beauty_plans.cancel', { planId: plan.id, reason: 'paciente desistiu' }, { session: pro, tenant: c.tenant });
    expect(cancelled.status).toBe('cancelled');
    await expectCode(call(h, 'beauty_plans.update', { planId: plan.id, title: 'x' }, { session: pro, tenant: c.tenant }), 'invalid_state');
  });
});

async function stepUpFor(s: Session) {
  const { stepUp } = await import('./harness');
  await stepUp(h, s);
}
