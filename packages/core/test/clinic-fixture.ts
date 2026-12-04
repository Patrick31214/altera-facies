import { call, makeFounder, signIn, STRONG_PASSWORD, type Harness, type Session } from './harness';

/** Build 2 tests: an organization with one unit, its owner and helpers to add members by role. */
export interface ClinicFixture {
  readonly founder: Session;
  readonly owner: Session;
  readonly orgId: string;
  readonly clinicId: string;
  readonly tenant: { orgId: string; clinicId: string };
  readonly clinicIds: string[];
  member(role: 'professional' | 'reception' | 'finance' | 'unit_manager', email: string, name: string): Promise<Session>;
}

let seq = 0;

export async function clinicFixture(h: Harness, opts: { founder?: Session; name?: string; clinics?: string[] } = {}): Promise<ClinicFixture> {
  const n = ++seq;
  const founder = opts.founder ?? (await makeFounder(h, `founder${n}@example.com`));
  const slug = `c${n}${Math.random().toString(36).slice(2, 7)}`;
  const o = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(
    h,
    'platform.organization.create',
    { name: opts.name ?? `Clínica ${slug}`, clinics: (opts.clinics ?? ['Centro']).map((name) => ({ name })), owner: { email: `owner@${slug}.com.br`, displayName: 'Dra. Marina' } },
    { session: founder },
  );
  const orgId = o.organizationId;
  const clinicId = o.clinicIds[0]!;
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Dra. Marina', password: STRONG_PASSWORD });
  const owner = await signIn(h, `owner@${slug}.com.br`);
  const roles = await call<{ items: { id: string; systemKey: string | null }[] }>(h, 'team.role.list', {}, { session: owner, tenant: { orgId } });
  return {
    founder,
    owner,
    orgId,
    clinicId,
    tenant: { orgId, clinicId },
    clinicIds: o.clinicIds,
    member: async (role, email, name) => {
      const inv = await call<{ link: string }>(h, 'team.invitation.create', { email, roleId: roles.items.find((r) => r.systemKey === role)!.id, clinicIds: [clinicId] }, { session: owner, tenant: { orgId } });
      await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(inv.link)![1]!, displayName: name, password: STRONG_PASSWORD });
      return signIn(h, email);
    },
  };
}
