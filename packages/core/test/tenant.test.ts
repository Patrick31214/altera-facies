import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actorFromToken, resolveTenant } from '../src/index';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, signIn, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let owner: Session;
let pro: Session;
let orgId: string;
let units: string[];

beforeAll(async () => {
  h = await createHarness('tenant');
  founder = await makeFounder(h);
  const o = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(h, 'platform.organization.create', { name: 'Aurora', clinics: [{ name: 'Unidade A' }, { name: 'Unidade B' }], owner: { email: 'o@a.com', displayName: 'Owner' } }, { session: founder });
  orgId = o.organizationId;
  units = o.clinicIds;
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Owner', password: STRONG_PASSWORD });
  owner = await signIn(h, 'o@a.com');
  const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'p@a.com', clinicIds: [units[0]] }, { session: owner, tenant: { orgId } });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(inv.link)![1]!, displayName: 'Pro', password: STRONG_PASSWORD });
  pro = await signIn(h, 'p@a.com');
});
afterAll(() => h.close());

const actor = async (s: Session) => (await actorFromToken(h.services, s.token, 'web'))!;

describe('tenant headers are validated against memberships', () => {
  it('accepts members, their units, and the Founder anywhere', async () => {
    expect(await resolveTenant(h.services, await actor(pro), { orgId, clinicId: units[0] })).toEqual({ orgId, clinicId: units[0] });
    expect(await resolveTenant(h.services, await actor(owner), { orgId, clinicId: units[1] })).toEqual({ orgId, clinicId: units[1] });
    expect(await resolveTenant(h.services, await actor(founder), { orgId, clinicId: units[1] })).toEqual({ orgId, clinicId: units[1] });
    expect(await resolveTenant(h.services, await actor(pro), {})).toEqual({ orgId: null, clinicId: null });
    expect(await resolveTenant(h.services, null, { orgId })).toEqual({ orgId: null, clinicId: null });
  });

  it('refuses everything else', async () => {
    const p = await actor(pro);
    await expectCode(resolveTenant(h.services, p, { orgId, clinicId: units[1] }), 'tenant_invalid');
    await expectCode(resolveTenant(h.services, p, { orgId: 'nope' }), 'tenant_invalid');
    await expectCode(resolveTenant(h.services, p, { clinicId: units[0] }), 'tenant_invalid');
    await expectCode(resolveTenant(h.services, p, { orgId, clinicId: 'nope' }), 'tenant_invalid');
    await expectCode(resolveTenant(h.services, p, { orgId: '01900000-0000-7000-8000-000000000000' }), 'tenant_invalid');
    await expectCode(resolveTenant(h.services, p, { orgId, clinicId: '01900000-0000-7000-8000-000000000000' }), 'tenant_invalid');
    const other = await call<{ organizationId: string }>(h, 'platform.organization.create', { name: 'Other', clinics: [{ name: 'Sede X' }], owner: { email: 'x@o.com', displayName: 'Owner X' } }, { session: founder });
    await expectCode(resolveTenant(h.services, p, { orgId: other.organizationId }), 'tenant_invalid');
    await call(h, 'platform.organization.set_status', { organizationId: orgId, status: 'suspended', reason: 'unpaid invoices' }, { session: founder });
    await expectCode(resolveTenant(h.services, p, { orgId }), 'tenant_invalid');
    expect(await resolveTenant(h.services, await actor(founder), { orgId })).toEqual({ orgId, clinicId: null });
  });
});
