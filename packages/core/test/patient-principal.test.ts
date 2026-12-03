import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { defineAction, enterPatientTenant, executeAction, ActionRegistry } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, makeFounder, request, type Harness } from './harness';

let h: Harness;
let a: ClinicFixture;
let b: ClinicFixture;
let pa: string;
let pb: string;

beforeAll(async () => {
  h = await createHarness('patientprincipal');
  const founder = await makeFounder(h);
  a = await clinicFixture(h, { founder });
  b = await clinicFixture(h, { founder });
  pa = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Paciente A' }, { session: a.owner, tenant: a.tenant })).id;
  pb = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Paciente B' }, { session: b.owner, tenant: b.tenant })).id;
});
afterAll(() => h.close());

// A portal-style action: the patient reads the number of their own record in one organization.
const myNumber = defineAction({
  id: 'test.portal.number',
  method: 'GET',
  path: '/test/portal/{patientId}',
  summary: { 'pt-BR': 't', en: 't', es: 't' },
  tags: ['test'],
  auth: 'patient',
  tenant: 'none',
  permission: 'account.notification.manage',
  audit: 'mutation',
  ai: 'never',
  input: z.object({ patientId: z.uuid() }),
  output: z.object({ recordNumber: z.number(), visible: z.number() }),
  handler: async (ctx, input) => {
    await enterPatientTenant(ctx, input.patientId);
    const r = await ctx.tx.execute<{ n: number; c: number }>(sql`select (select record_number from patients where id = ${input.patientId}) n, (select count(*)::int from patients) c`);
    return { recordNumber: r.rows[0]!.n, visible: r.rows[0]!.c };
  },
});

describe('patient principal (portal realm)', () => {
  const base = (patients: { orgId: string; patientId: string }[] | null) => ({
    services: h.services,
    actor: null,
    tenant: { orgId: null, clinicId: null },
    request: request(),
    locale: 'pt-BR' as const,
    patient: patients ? { accountId: '01900000-0000-7000-8000-0000000000aa', sessionId: '01900000-0000-7000-8000-0000000000bb', patients, locale: 'pt-BR' as const } : null,
  });
  it('requires a patient session, sees only the entered organization and audits as the patient', async () => {
    await expectCode(executeAction(myNumber, { patientId: pa }, base(null)), 'unauthenticated');
    const r = await executeAction(myNumber, { patientId: pa }, base([{ orgId: a.orgId, patientId: pa }]));
    expect(r.output).toEqual({ recordNumber: 1, visible: 1 });
    await expectCode(executeAction(myNumber, { patientId: pb }, base([{ orgId: a.orgId, patientId: pa }])), 'not_found');
    const audit = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ actor_type: string; organization_id: string }>(sql`select actor_type, organization_id from audit_events where action = 'test.portal.number'`));
    expect(audit.rows).toEqual([{ actor_type: 'patient', organization_id: a.orgId }]);
  });
  it('the registry refuses patient actions without a self-service permission or exposed to the AI', () => {
    expect(() => new ActionRegistry().register({ ...myNumber, id: 'test.portal.x', path: '/x', permission: 'patients.patient.read' } as never)).toThrow(/self-service/);
    expect(() => new ActionRegistry().register({ ...myNumber, id: 'test.portal.y', path: '/y', ai: 'read' } as never)).toThrow(/never exposed/);
  });
});
