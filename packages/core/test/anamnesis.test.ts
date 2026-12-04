import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let c: ClinicFixture;
let other: ClinicFixture;
let pro: Session;
let otherPro: Session;
let rec: Session;
let fin: Session;

type Summary = { id: string; status: string; flags: Record<string, boolean>; answeredCount: number; requiredMissing: number; supersedesId: string | null; supersededById: string | null; correctionReason: string | null };
type Detail = Summary & { patientId: string; version: { id: string; number: number; sections: { questions: { id: string; required: boolean }[] }[] }; answers: Record<string, { value: unknown; details?: string | null }>; alertsRaised?: number };
type FormDetail = { id: string; name: string; isDefault: boolean; publishedNumber: number | null; hasDraft: boolean; published: { id: string; number: number; contentHash: string; sections: unknown[] } | null; draft: { id: string; number: number; contentHash: string } | null };

const healthy = {
  allergies: { value: false },
  anesthetic_allergy: { value: false },
  product_reaction: { value: false },
  anticoagulants: { value: false },
  pregnant: { value: false },
  neuromuscular: { value: false },
  autoimmune: { value: false },
  diabetes: { value: false },
  herpes: { value: false },
  keloid: { value: false },
  previous: { value: ['toxin'] },
  permanent_filler: { value: false },
  complications: { value: false },
  smoking: { value: 'never' },
  goals: { value: 'Suavizar as linhas da testa' },
};

let patientId: string;

/** The database's own message for a statement it refuses (triggers). */
async function dbError(statement: ReturnType<typeof sql>): Promise<string> {
  try {
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(statement));
  } catch (error) {
    return String((error as { cause?: { message?: string } }).cause?.message ?? error);
  }
  return 'no error';
}

beforeAll(async () => {
  h = await createHarness('anamnesis');
  c = await clinicFixture(h);
  other = await clinicFixture(h, { founder: c.founder });
  pro = await c.member('professional', 'pro@anamnesis.test', 'Dra. Paula');
  otherPro = await c.member('professional', 'pro2@anamnesis.test', 'Dr. Otto');
  rec = await c.member('reception', 'rec@anamnesis.test', 'Rita');
  fin = await c.member('finance', 'fin@anamnesis.test', 'Fábio');
  patientId = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Helena Duarte', responsibleProfessionalId: pro.userId }, { session: c.owner, tenant: c.tenant })).id;
});
afterAll(() => h.close());

describe('anamnesis forms', () => {
  it('installs the built-in form on first use and lists the templates', async () => {
    const list = await call<{ items: unknown[]; templates: { key: string; installed: boolean }[] }>(h, 'anamnesis.forms.list', {}, { session: c.owner, tenant: c.tenant });
    expect(list.items).toEqual([]);
    expect(list.templates).toEqual([expect.objectContaining({ key: 'hof_facial', installed: false })]);
    const form = await call<FormDetail>(h, 'anamnesis.forms.install', { templateKey: 'hof_facial' }, { session: c.owner, tenant: c.tenant });
    expect(form).toMatchObject({ isDefault: true, publishedNumber: 1, hasDraft: false });
    await expectCode(call(h, 'anamnesis.forms.install', { templateKey: 'hof_facial' }, { session: c.owner, tenant: c.tenant }), 'already_exists');
    // Professionals read forms; only managers of the organization change them.
    await call(h, 'anamnesis.forms.get', { formId: form.id }, { session: pro, tenant: c.tenant });
    await expectCode(call(h, 'anamnesis.forms.install', { templateKey: 'hof_facial' }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'anamnesis.forms.get', { formId: form.id }, { session: other.owner, tenant: other.tenant }), 'not_found');
  });

  it('versions a copy: draft, review, publish exactly what was reviewed; published versions never change', async () => {
    const forms = await call<{ items: { id: string }[] }>(h, 'anamnesis.forms.list', {}, { session: c.owner, tenant: c.tenant });
    const copy = await call<FormDetail>(h, 'anamnesis.forms.create', { name: 'Anamnese curta', copyFromFormId: forms.items[0]!.id }, { session: c.owner, tenant: c.tenant });
    expect(copy).toMatchObject({ publishedNumber: null, hasDraft: true });
    const sections = [{ id: 'main', title: 'Principal', questions: [{ id: 'allergies', kind: 'yes_no', label: 'Alergias?', required: true, alert: { when: true, kind: 'allergy', severity: 'moderate', flag: 'allergies' } }] }];
    const saved = await call<FormDetail>(h, 'anamnesis.forms.save_draft', { formId: copy.id, sections }, { session: c.owner, tenant: c.tenant });
    // Invalid forms are refused (duplicate ids, alert on a text question).
    await expectCode(call(h, 'anamnesis.forms.save_draft', { formId: copy.id, sections: [{ id: 'm', title: 'M', questions: [{ id: 'a', kind: 'text', label: 'A', required: false, alert: { when: true, kind: 'allergy', severity: 'low' } }] }] }, { session: c.owner, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'anamnesis.forms.publish', { formId: copy.id, contentHash: '0'.repeat(64) }, { session: c.owner, tenant: c.tenant }), 'conflict');
    const published = await call<FormDetail>(h, 'anamnesis.forms.publish', { formId: copy.id, contentHash: saved.draft!.contentHash }, { session: c.owner, tenant: c.tenant });
    expect(published).toMatchObject({ publishedNumber: 1, hasDraft: false });
    // A new draft becomes version 2; publishing it supersedes version 1.
    const v2 = await call<FormDetail>(h, 'anamnesis.forms.save_draft', { formId: copy.id, sections: [{ ...sections[0]!, title: 'Principal (rev.)' }] }, { session: c.owner, tenant: c.tenant });
    expect(v2.draft?.number).toBe(2);
    const after = await call<FormDetail>(h, 'anamnesis.forms.publish', { formId: copy.id, contentHash: v2.draft!.contentHash }, { session: c.owner, tenant: c.tenant });
    expect(after.publishedNumber).toBe(2);
    expect(await dbError(sql`update anamnesis_form_versions set sections = '[]'::jsonb where id = ${published.published!.id}`)).toMatch(/never changes/);
    await call(h, 'anamnesis.forms.archive', { formId: copy.id, reason: 'Não usamos mais' }, { session: c.owner, tenant: c.tenant });
    expect((await call<{ items: { id: string }[] }>(h, 'anamnesis.forms.list', { archived: 'true' }, { session: c.owner, tenant: c.tenant })).items.map((f) => f.id)).toEqual([copy.id]);
    await call(h, 'anamnesis.forms.restore', { formId: copy.id }, { session: c.owner, tenant: c.tenant });
  });
});

describe('patient anamnesis', () => {
  let draft: Detail;
  it('starts a draft on the default form, saves answers encrypted and reports what is missing', async () => {
    draft = await call<Detail>(h, 'anamnesis.responses.start', { patientId }, { session: pro, tenant: c.tenant });
    expect(draft).toMatchObject({ status: 'draft', answeredCount: 0 });
    expect(draft.requiredMissing).toBeGreaterThan(10);
    // Starting again returns the same draft.
    expect((await call<Detail>(h, 'anamnesis.responses.start', { patientId }, { session: pro, tenant: c.tenant })).id).toBe(draft.id);
    const saved = await call<Detail>(h, 'anamnesis.responses.save', { responseId: draft.id, answers: { allergies: { value: true, details: 'Dipirona' }, goals: { value: 'Testa' } } }, { session: pro, tenant: c.tenant });
    expect(saved).toMatchObject({ answeredCount: 2, answers: { allergies: { value: true, details: 'Dipirona' } } });
    // Wrong shapes and unknown questions are refused.
    await expectCode(call(h, 'anamnesis.responses.save', { responseId: draft.id, answers: { allergies: { value: 'sim' } } }, { session: pro, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'anamnesis.responses.save', { responseId: draft.id, answers: { nope: { value: true } } }, { session: pro, tenant: c.tenant }), 'validation_failed');
    await expectCode(call(h, 'anamnesis.responses.save', { responseId: draft.id, answers: { smoking: { value: 'often' } } }, { session: pro, tenant: c.tenant }), 'validation_failed');
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ a: string }>(sql`select answers_ciphertext a from anamnesis_responses where id = ${draft.id}`));
    expect(raw.rows[0]?.a).toMatch(/^v1\./);
    expect(raw.rows[0]?.a).not.toContain('Dipirona');
    // Completing with required questions missing names them.
    const err = await expectCode(call(h, 'anamnesis.responses.complete', { responseId: draft.id }, { session: pro, tenant: c.tenant }), 'validation_failed');
    expect(Object.keys((err.details as { fields: object }).fields)).toContain('answers.pregnant');
  });

  it('completes: freezes the answers, raises alerts and the header flags', async () => {
    const done = await call<Detail>(h, 'anamnesis.responses.complete', { responseId: draft.id, answers: { ...healthy, allergies: { value: true, details: 'Dipirona' }, anticoagulants: { value: true, details: 'AAS 100 mg' } } }, { session: pro, tenant: c.tenant });
    expect(done).toMatchObject({ status: 'completed', alertsRaised: 2, flags: { allergies: true, anticoagulants: true, pregnant: false, anesthetic_allergy: false } });
    const alerts = await call<{ items: { kind: string; severity: string; source: string; description: string }[] }>(h, 'patients.alerts.list', { patientId }, { session: pro, tenant: c.tenant });
    expect(alerts.items.map((a) => [a.kind, a.source]).sort()).toEqual([
      ['allergy', 'anamnesis'],
      ['medication', 'anamnesis'],
    ]);
    expect(alerts.items.find((a) => a.kind === 'allergy')?.description).toContain('Dipirona');
    await expectCode(call(h, 'anamnesis.responses.save', { responseId: draft.id, answers: healthy }, { session: pro, tenant: c.tenant }), 'conflict');
    expect(await dbError(sql`update anamnesis_responses set flags = '{}'::jsonb where id = ${draft.id}`)).toMatch(/never changes/);
    const list = await call<{ current: Summary; draft: Summary | null; items: Summary[] }>(h, 'anamnesis.responses.by_patient', { patientId }, { session: pro, tenant: c.tenant });
    expect(list.current.id).toBe(draft.id);
    expect(list.draft).toBeNull();
  });

  it('corrects (LGPD): a new set supersedes the old one with the reason, and replaces its alerts', async () => {
    // Correcting is sensitive: it asks for a recent re-authentication.
    h.advance(65 * 60_000);
    await expectCode(call(h, 'anamnesis.responses.correct', { responseId: draft.id, answers: healthy, reason: 'Paciente esclareceu' }, { session: pro, tenant: c.tenant }), 'step_up_required');
    await stepUp(h, pro);
    await expectCode(call(h, 'anamnesis.responses.correct', { responseId: draft.id, answers: { ...healthy, allergies: { value: true, details: 'Dipirona' }, anticoagulants: { value: true, details: 'AAS 100 mg' } }, reason: 'Sem mudança' }, { session: pro, tenant: c.tenant }), 'conflict');
    const fixed = await call<Detail>(h, 'anamnesis.responses.correct', { responseId: draft.id, answers: { ...healthy, allergies: { value: true, details: 'Dipirona' } }, reason: 'Parou o AAS há 6 meses' }, { session: pro, tenant: c.tenant });
    expect(fixed).toMatchObject({ status: 'completed', supersedesId: draft.id, correctionReason: 'Parou o AAS há 6 meses', alertsRaised: 1, flags: { anticoagulants: false } });
    const old = await call<Detail>(h, 'anamnesis.responses.get', { responseId: draft.id }, { session: pro, tenant: c.tenant });
    expect(old).toMatchObject({ status: 'superseded', supersededById: fixed.id, answers: { anticoagulants: { value: true, details: 'AAS 100 mg' } } });
    const alerts = await call<{ items: { kind: string }[] }>(h, 'patients.alerts.list', { patientId }, { session: pro, tenant: c.tenant });
    expect(alerts.items.map((a) => a.kind)).toEqual(['allergy']);
    // The audit records which questions changed, never the answers.
    const audit = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ after: { changedQuestions: string[] } }>(sql`select after from audit_events where action = 'anamnesis.responses.correct' and target_id = ${fixed.id}`));
    expect(audit.rows[0]?.after.changedQuestions).toEqual(['anticoagulants']);
    expect(JSON.stringify(audit.rows[0])).not.toContain('AAS');
    await expectCode(call(h, 'anamnesis.responses.correct', { responseId: draft.id, answers: healthy, reason: 'De novo' }, { session: pro, tenant: c.tenant }), 'conflict');
  });

  it('a new anamnesis starts from the latest answers; drafts can be discarded with a reason', async () => {
    const next = await call<Detail>(h, 'anamnesis.responses.start', { patientId }, { session: pro, tenant: c.tenant });
    expect(next.answers.allergies).toEqual({ value: true, details: 'Dipirona' });
    expect(next.requiredMissing).toBe(0);
    await call(h, 'anamnesis.responses.discard', { responseId: next.id, reason: 'Aberto por engano' }, { session: pro, tenant: c.tenant });
    await expectCode(call(h, 'anamnesis.responses.get', { responseId: next.id }, { session: pro, tenant: c.tenant }), 'not_found');
  });

  it('is permission-gated: own patients only for professionals; reception, finance and other tenants see nothing', async () => {
    await expectCode(call(h, 'anamnesis.responses.by_patient', { patientId }, { session: otherPro, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'anamnesis.responses.start', { patientId }, { session: otherPro, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'anamnesis.responses.by_patient', { patientId }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'anamnesis.responses.by_patient', { patientId }, { session: fin, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'anamnesis.responses.by_patient', { patientId }, { session: other.owner, tenant: other.tenant }), 'not_found');
    // The organization's owner sees everything.
    expect((await call<{ items: unknown[] }>(h, 'anamnesis.responses.by_patient', { patientId }, { session: c.owner, tenant: c.tenant })).items.length).toBe(2);
  });
});
