/**
 * `pnpm scale` — loads 200 000 users (encrypted e-mails, memberships, grants) and 1 000 000
 * audit events into a separate database (altera_scale), then times the main queries through
 * the real code paths (actions, permission engine, blind-index lookup) and writes
 * docs/performance.md. Development only.
 */
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
  FieldEncryption,
  MemoryChallengeStore,
  MemoryMailer,
  NotConnectedPaymentProvider,
  PermissionEngine,
  SpendGuard,
  bootstrapFounder,
  defaultCoreConfig,
  emailAad,
  executeAction,
  findUserIdByEmail,
  parseKeyList,
  registry,
  syncPermissionCatalog,
  type Actor,
  type Services,
  MemoryJobEnqueuer,
  MemoryObjectStorage,
  MemoryRealtime,
  NotConfiguredAiClient,
} from '@af/core';
import { createDatabase, migrate, newId, withContext } from '@af/db';
import pg from 'pg';

if (process.env.NODE_ENV === 'production') throw new Error('the scale script is for development only');
const USERS = Number(process.env.SCALE_USERS ?? 200_000);
const AUDIT = Number(process.env.SCALE_AUDIT ?? 1_000_000);
const ORGS = 50;
const adminBase = process.env.DATABASE_ADMIN_URL;
const appBase = process.env.DATABASE_URL;
if (!adminBase || !appBase) throw new Error('DATABASE_ADMIN_URL and DATABASE_URL are required');
const withDb = (url: string, db: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
};
const log = (s: string) => console.log(`[scale] ${s}`);
const t0 = performance.now();

// 1. Fresh database
const admin = new pg.Client({ connectionString: adminBase });
await admin.connect();
await admin.query('drop database if exists altera_scale with (force)');
await admin.query('create database altera_scale');
await admin.end();
const appUrl = new URL(appBase);
await migrate({ adminUrl: withDb(adminBase, 'altera_scale'), appUser: { name: decodeURIComponent(appUrl.username), password: decodeURIComponent(appUrl.password) } });
const ownerPg = new pg.Client({ connectionString: withDb(adminBase, 'altera_scale') });
await ownerPg.connect();
await ownerPg.query(`select af_ensure_monthly_partitions('audit_events', 7, 1)`);

const database = createDatabase({ url: withDb(appBase, 'altera_scale'), max: 8, applicationName: 'af-scale' });
const crypto = new FieldEncryption(database.db, {
  keks: parseKeyList(process.env.ENCRYPTION_KEKS ?? ''),
  activeKekId: process.env.ENCRYPTION_ACTIVE_KEK ?? '',
  blindIndexKey: Buffer.from(process.env.BLIND_INDEX_KEY ?? '', 'base64'),
});
await crypto.init();
await syncPermissionCatalog(database.db);
const services: Services = {
  db: database.db,
  crypto,
  permissions: new PermissionEngine(database.db),
  mailer: new MemoryMailer(),
  config: defaultCoreConfig({ secretKey: Buffer.alloc(32, 1) }),
  spend: new SpendGuard(database.db),
  challenges: new MemoryChallengeStore(),
  payments: new NotConnectedPaymentProvider(),
  now: () => new Date(),
  // Build 2: scripts never upload, deliver or call the AI.
  storage: new MemoryObjectStorage(),
  jobs: new MemoryJobEnqueuer(),
  realtime: new MemoryRealtime(),
  ai: new NotConfiguredAiClient(),
};
const { userId: founderId } = await bootstrapFounder(services, { email: 'founder@scale.local', displayName: 'Founder', password: 'correct horse battery staple 42' });

// 2. Organizations and units
log(`creating ${ORGS} organizations and ${ORGS * 2} units`);
await ownerPg.query(`
  insert into organizations (id, name, slug)
  select af_uuidv7(), 'Clínica ' || g, 'clinica-' || g from generate_series(1, ${ORGS}) g;
  insert into clinics (id, organization_id, name, slug)
  select af_uuidv7(), o.id, o.name || ' · ' || u, 'unidade-' || u from organizations o cross join generate_series(1, 2) u;`);

// 3. Users with real encryption and blind indexes, in batches
log(`creating ${USERS} users (AES-256-GCM e-mails + HMAC blind indexes)`);
const BATCH = 2_000;
for (let start = 0; start < USERS; start += BATCH) {
  const ids: string[] = [];
  const cts: string[] = [];
  const bidx: string[] = [];
  const names: string[] = [];
  for (let i = start; i < Math.min(USERS, start + BATCH); i++) {
    const id = newId();
    const email = `user${i}@scale.local`;
    ids.push(id);
    cts.push(crypto.encrypt(email, emailAad(id)));
    bidx.push(`\\x${crypto.blindIndex('email', email).toString('hex')}`);
    names.push(`Pessoa ${i}`);
  }
  await ownerPg.query(
    `insert into users (id, email_ciphertext, email_bidx, display_name, mfa_enrolled_at, created_at)
     select unnest($1::uuid[]), unnest($2::text[]), unnest($3::bytea[]), unnest($4::text[]), now(), now() - (random() * interval '365 days')`,
    [ids, cts, bidx, names],
  );
  if ((start / BATCH) % 20 === 0) log(`  ${start + ids.length} users`);
}
log('memberships, unit assignments and grants');
await ownerPg.query(`
  with u as (select id, row_number() over (order by id) as n from users where id <> '${founderId}'),
       o as (select id, row_number() over (order by id) as n from organizations)
  insert into memberships (id, organization_id, user_id, title, created_at)
  select af_uuidv7(), o.id, u.id, 'Profissional', now() - (random() * interval '365 days')
  from u join o on o.n = 1 + (u.n % ${ORGS});
  insert into membership_clinics (id, membership_id, organization_id, clinic_id)
  select af_uuidv7(), m.id, m.organization_id, (select c.id from clinics c where c.organization_id = m.organization_id order by c.id limit 1)
  from memberships m;
  insert into grants (id, user_id, permission_key, scope_type, organization_id, clinic_id)
  select af_uuidv7(), m.user_id, k.key, 'organization', m.organization_id, null
  from memberships m cross join (values ('team.member.read'), ('org.clinic.read'), ('billing.entitlement.read')) k(key);`);

// 4. One million audit events over the last six months
log(`creating ${AUDIT} audit events`);
const AUDIT_BATCH = 100_000;
for (let done = 0; done < AUDIT; done += AUDIT_BATCH) {
  await ownerPg.query(`
    with orgs as (select array_agg(id) a from organizations), us as (select array_agg(id) a from (select id from users limit 5000) x)
    insert into audit_events (id, occurred_at, organization_id, actor_type, actor_user_id, action, target_type, target_id, outcome, metadata, ip, request_id)
    select af_uuidv7(), now() - (random() * interval '180 days'),
           orgs.a[1 + (g % ${ORGS})], 'user', us.a[1 + (g % 5000)],
           (array['team.member.update','team.grant.create','org.clinic.update','auth.sign_in','account.profile.update'])[1 + (g % 5)],
           'user', 'target-' || (g % 20000), 'success', jsonb_build_object('n', g), '10.0.0.1', 'req-' || g
    from generate_series(1, ${AUDIT_BATCH}) g, orgs, us`);
  log(`  ${done + AUDIT_BATCH} audit events`);
}
await ownerPg.query('analyze');
log(`data loaded in ${((performance.now() - t0) / 1000).toFixed(0)} s`);

// 5. Measurements through the real code paths
const founder: Actor = { userId: founderId, isFounder: true, sessionId: newId(), sessionKind: 'web', sessionState: 'active', stepUpAt: new Date(), locale: 'pt-BR', deviceId: null };
const bigOrg = (await ownerPg.query<{ id: string }>('select id from organizations order by id limit 1')).rows[0]!.id;
const someUser = (await ownerPg.query<{ id: string }>(`select user_id as id from memberships where organization_id = $1 limit 1`, [bigOrg])).rows[0]!.id;
const run = (id: string, input: unknown, tenant: { orgId: string | null }) =>
  executeAction(registry.get(id)!, input, { services, actor: founder, tenant: { orgId: tenant.orgId, clinicId: null }, request: { requestId: newId(), ip: '127.0.0.1', userAgent: 'scale', deviceUuid: null }, locale: 'pt-BR' });

async function measure(name: string, fn: () => Promise<unknown>, runs = 25): Promise<{ name: string; p50: number; p95: number; max: number }> {
  await fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    await fn();
    times.push(performance.now() - s);
  }
  times.sort((a, b) => a - b);
  const r = { name, p50: times[Math.floor(runs * 0.5)]!, p95: times[Math.floor(runs * 0.95)]!, max: times[runs - 1]! };
  log(`${name}: p50 ${r.p50.toFixed(1)} ms · p95 ${r.p95.toFixed(1)} ms`);
  return r;
}

const firstMembers = (await run('team.member.list', { limit: 50 }, { orgId: bigOrg })).output as { nextCursor: string };
let deepCursor = firstMembers.nextCursor;
for (let i = 0; i < 60 && deepCursor; i++) deepCursor = ((await run('team.member.list', { limit: 50, cursor: deepCursor }, { orgId: bigOrg })).output as { nextCursor: string }).nextCursor;
const firstAudit = (await run('org.audit.list', { limit: 50 }, { orgId: bigOrg })).output as { nextCursor: string };
let deepAudit = firstAudit.nextCursor;
for (let i = 0; i < 100 && deepAudit; i++) deepAudit = ((await run('org.audit.list', { limit: 50, cursor: deepAudit }, { orgId: bigOrg })).output as { nextCursor: string }).nextCursor;

const results = [
  await measure('Find a user by e-mail (blind index) among 200k', () => withContext(database.db, { scope: 'system' }, (tx) => findUserIdByEmail(tx, crypto, 'user123456@scale.local'))),
  await measure('Load a user’s effective permissions (cold cache)', () => new PermissionEngine(database.db).forUser(someUser)),
  await measure('Team members, first page of 50 (4 000-member organization, e-mails decrypted)', () => run('team.member.list', { limit: 50 }, { orgId: bigOrg })),
  await measure('Team members, page 60 (keyset cursor)', () => run('team.member.list', { limit: 50, cursor: deepCursor }, { orgId: bigOrg })),
  await measure('Organization audit log, first page of 50 (1M events)', () => run('org.audit.list', { limit: 50 }, { orgId: bigOrg })),
  await measure('Organization audit log, page 100 (keyset cursor)', () => run('org.audit.list', { limit: 50, cursor: deepAudit }, { orgId: bigOrg })),
  await measure('Audit events of one target (platform)', () => run('platform.audit.list', { limit: 50, targetType: 'user', targetId: 'target-777' }, { orgId: null })),
  await measure('Audit events of one actor (platform)', () => run('platform.audit.list', { limit: 50, actorUserId: someUser }, { orgId: null })),
  await measure('Founder overview (counts, MRR history, activity)', () => run('platform.overview.get', {}, { orgId: null }), 10),
];

const rows = (await ownerPg.query<{ users: string; audit: string; grants: string; memberships: string }>(`
  select (select count(*) from users) users, (select count(*) from audit_events) audit,
         (select count(*) from grants) grants, (select count(*) from memberships) memberships`)).rows[0]!;
const md = `<!-- GENERATED by \`pnpm scale\` — rerun to refresh. -->

# Performance at scale

Measured on ${new Date().toISOString().slice(0, 10)} with PostgreSQL 17, through the real code paths (the action executor with
row-level security, the permission engine, field decryption), on the development container
(${process.env.SCALE_MACHINE ?? 'shared CPU, embedded PostgreSQL with default settings'}).

Data: ${Number(rows.users).toLocaleString('en')} users (encrypted e-mails with blind indexes), ${Number(rows.memberships).toLocaleString('en')} memberships, ${Number(rows.grants).toLocaleString('en')} grants,
${Number(rows.audit).toLocaleString('en')} audit events in monthly partitions over six months, ${ORGS} organizations.

| Query | p50 (ms) | p95 (ms) | max (ms) |
|---|---:|---:|---:|
${results.map((r) => `| ${r.name} | ${r.p50.toFixed(1)} | ${r.p95.toFixed(1)} | ${r.max.toFixed(1)} |`).join('\n')}

All lists use keyset pagination (no OFFSET): a deep page costs the same as the first one. Every filter
column and foreign key is indexed (enforced by a test in packages/db).
`;
writeFileSync(new URL('../../../docs/performance.md', import.meta.url), md);
log('wrote docs/performance.md');
await ownerPg.end();
await database.close();
if (!process.argv.includes('--keep')) {
  const a = new pg.Client({ connectionString: adminBase });
  await a.connect();
  await a.query('drop database if exists altera_scale with (force)');
  await a.end();
}
