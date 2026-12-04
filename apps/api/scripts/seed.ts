/**
 * Development data ONLY: the Founder, the demo organization "Clínica Aurora" with two units,
 * staff in different roles, demo plans, promo codes and links, usage prices and limits.
 * Refuses to run in production (NODE_ENV/APP_ENV) and is not included in production images.
 * Every dev account uses the same password and TOTP secret, printed at the end.
 *
 * Build 6A · on a server (SERVER_ROLE set) it runs only when SERVER_ROLE=test, as the demo-data command
 * (infra/scripts/demo-data.sh): every demo account gets its own random password and TOTP secret generated there,
 * printed once as `AF_DEMO_ACCOUNT` lines for the script to save; the public development credentials below are
 * never used. The Founder must already exist (created by its owner) and is never given a password or factor.
 */
import { sql } from 'drizzle-orm';
import {
  MemoryChallengeStore,
  MemoryMailer,
  NotConnectedPaymentProvider,
  SpendGuard,
  aadFor,
  bootstrapFounder,
  defaultCoreConfig,
  executeAction,
  findUserIdByEmail,
  registry,
  regenerateRecoveryCodes,
  totpUri,
  type Actor,
  type Services,
  MemoryJobEnqueuer,
  MemoryObjectStorage,
  MemoryRealtime,
  NotConfiguredAiClient,
} from '@af/core';
import { mfaTotpFactors, newId, users, withContext } from '@af/db';
// Build 6A · demo data on test servers
import { randomBytes } from 'node:crypto';
import { Secret } from 'otpauth';
import { hashToken } from '@af/core';
import { eq } from 'drizzle-orm';
import { cliRuntime } from './runtime-lite';
// Build 4
import { seedSupport } from './seed-support';
import { seedGrowth } from './seed-growth';
import { seedPayments } from './seed-payments';
// Build 2
import { seedActor, seedBuild2 } from './seed-build2/index';

// Build 6A · on a server the seed is the demo-data command of a TEST server only.
const SERVER_ROLE = process.env.SERVER_ROLE?.trim() ?? '';
const ON_SERVER = SERVER_ROLE !== '';
if (ON_SERVER && SERVER_ROLE !== 'test') {
  console.error(`Refusing to seed: demo data exists only on test servers (SERVER_ROLE=test); this server is "${SERVER_ROLE}".`);
  process.exit(1);
}
if (!ON_SERVER && (process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production')) {
  console.error('Refusing to seed: this is a production environment. Seeds are for development only.');
  process.exit(1);
}

export const DEV_PASSWORD = process.env.SEED_PASSWORD ?? 'altera-dev-password-2026';
export const DEV_TOTP_SECRET = process.env.SEED_TOTP_SECRET ?? 'KVKFKRCPNZQUYMLXOVYDSQKJKZDTSRLD';

/** Build 6A · the sign-in of one seeded account: the shared development one, or (on a test server) its own. */
interface SeedCredential {
  readonly password: string;
  readonly totpSecret: string;
}
const serverCredentials = new Map<string, SeedCredential>();
function credentialFor(email: string): SeedCredential {
  if (!ON_SERVER) return { password: DEV_PASSWORD, totpSecret: DEV_TOTP_SECRET };
  const key = email.toLowerCase();
  let c = serverCredentials.get(key);
  if (!c) {
    c = { password: `demo-${randomBytes(15).toString('base64url')}`, totpSecret: new Secret({ size: 20 }).base32 };
    serverCredentials.set(key, c);
  }
  return c;
}
const FOUNDER_EMAIL = process.env.SEED_FOUNDER_EMAIL ?? 'founder@altera.local';

const rt = await cliRuntime();
const mailer = new MemoryMailer();
const services: Services = {
  db: rt.db,
  crypto: rt.crypto,
  permissions: rt.permissions,
  mailer,
  config: defaultCoreConfig({
    environment: 'development',
    appUrl: process.env.PUBLIC_APP_URL ?? 'http://localhost:3000',
    secretKey: Buffer.from(process.env.SECRET_KEY ?? '', 'base64'),
  }),
  spend: new SpendGuard(rt.db),
  challenges: new MemoryChallengeStore(),
  payments: new NotConnectedPaymentProvider(),
  now: () => new Date(),
  // Build 2: scripts never upload, deliver or call the AI.
  storage: new MemoryObjectStorage(),
  jobs: new MemoryJobEnqueuer(),
  realtime: new MemoryRealtime(),
  ai: new NotConfiguredAiClient(),
};

async function existingFounder(): Promise<string | null> {
  const r = await withContext(rt.db, { scope: 'system' }, (tx) => tx.execute<{ user_id: string }>(sql`select user_id from founder`));
  return r.rows[0]?.user_id ?? null;
}

/** Build 6A · the e-mail an invitation was sent to (the seed accepts its own invitations). */
async function invitationEmail(token: string): Promise<string> {
  return withContext(rt.db, { scope: 'system' }, async (tx) => {
    const r = await tx.execute<{ id: string; email_ciphertext: string }>(sql`select id, email_ciphertext from invitations where token_hash = ${hashToken(token)}`);
    const row = r.rows[0];
    if (!row) throw new Error('seed: invitation not found');
    return rt.crypto.decrypt(row.email_ciphertext, aadFor('invitations', 'email', row.id));
  });
}

/** Gives a dev account a confirmed TOTP factor with its seed secret and recovery codes. */
async function enrollDevTotp(userId: string, email: string): Promise<void> {
  await withContext(rt.db, { scope: 'system', userId }, async (tx) => {
    const has = await tx.execute(sql`select 1 from mfa_totp_factors where user_id = ${userId} and confirmed_at is not null`);
    if (has.rows.length) return;
    const id = newId();
    await tx.insert(mfaTotpFactors).values({ id, userId, secretCiphertext: rt.crypto.encrypt(credentialFor(email).totpSecret, aadFor('mfa_totp_factors', 'secret', id)), confirmedAt: new Date() });
    await tx.update(users).set({ mfaEnrolledAt: new Date() }).where(eq(users.id, userId));
    await regenerateRecoveryCodes({ tx, services } as never, userId);
  });
}

let founderId = await existingFounder();
if (ON_SERVER) {
  // The real Founder (created by its owner with founder-bootstrap.sh) is never given a password or factor here.
  if (!founderId) {
    console.error('Create the Founder first (infra/scripts/founder-bootstrap.sh), then load the demo data.');
    process.exit(1);
  }
} else {
  if (!founderId) {
    founderId = (await bootstrapFounder(services, { email: FOUNDER_EMAIL, displayName: 'Patrick', password: DEV_PASSWORD, from: 'dev-seed' })).userId;
  }
  await enrollDevTotp(founderId, FOUNDER_EMAIL);
}

const founder: Actor = {
  userId: founderId,
  isFounder: true,
  sessionId: newId(),
  sessionKind: 'web',
  sessionState: 'active',
  stepUpAt: new Date(),
  locale: 'pt-BR',
  deviceId: null,
};

async function run<T>(id: string, input: unknown, tenant: { orgId?: string | null; clinicId?: string | null } = {}, actor: Actor = founder): Promise<T> {
  const action = registry.get(id);
  if (!action) throw new Error(`unknown action ${id}`);
  const r = await executeAction(action, input, {
    services,
    actor,
    tenant: { orgId: tenant.orgId ?? null, clinicId: tenant.clinicId ?? null },
    request: { requestId: newId(), ip: '127.0.0.1', userAgent: 'dev-seed', deviceUuid: null },
    locale: 'pt-BR',
  });
  return r.output as T;
}

const already = await withContext(rt.db, { scope: 'system' }, (tx) => tx.execute(sql`select 1 from organizations where slug = 'clinica-aurora'`));
if (already.rows.length) {
  console.log('The development data is already there. Nothing to do.');
} else {
  // ── Usage prices (development values; the Founder sets the real ones) ──────────
  const prices: [string, number, number, number][] = [
    ['whatsapp.message.marketing', 35, 31, 1],
    ['whatsapp.message.utility', 6, 4, 1],
    ['whatsapp.message.authentication', 6, 4, 1],
    ['whatsapp.message.service', 0, 0, 1],
    ['ai.credit', 2, 1, 1],
    ['face3d.reconstruction', 250, 90, 1],
  ];
  for (const [meterKey, unitPriceCents, unitCostCents, perQuantity] of prices) {
    await run('platform.usage_price.set', { meterKey, unitPriceCents, unitCostCents, perQuantity, note: 'development seed' });
  }
  await run('platform.spend_limit.set', { scopeType: 'platform', meterKey: '*', period: 'day', measure: 'cost', limitCents: 50_000 });
  await run('platform.spend_limit.set', { scopeType: 'platform', meterKey: '*', period: 'month', measure: 'cost', limitCents: 1_000_000 });

  // ── Plans (screen 15) ───────────────────────────────────────────────────────────
  const modules = (on: string[]) =>
    ['studio_3d', 'ar_live', 'face_ai', 'photo_ai', 'beauty_plan', 'passport', 'secretary_ai', 'care_ai', 'voice_clinic', 'emergency', 'stock', 'finance_ai', 'marketing_ai', 'copilot', 'multi_units', 'api'].map(
      (m) => ({ key: `module.${m}`, enabled: on.includes(m) }),
    );
  const limits = (l: Record<string, number | null>) => Object.entries(l).map(([k, v]) => ({ key: `limit.${k}`, enabled: true, limitValue: v }));
  const all = ['studio_3d', 'ar_live', 'face_ai', 'photo_ai', 'beauty_plan', 'passport', 'secretary_ai', 'care_ai', 'voice_clinic', 'emergency', 'stock', 'finance_ai', 'copilot'];
  type P = { id: string };
  const solo = await run<P>('platform.plan.create', {
    code: 'solo', name: 'Solo', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, trialDays: 14, status: 'active', displayOrder: 1,
    description: '1 profissional',
    entitlements: [...modules(['beauty_plan', 'passport', 'secretary_ai', 'care_ai', 'copilot', 'emergency']), ...limits({ seats: 1, units: 1, active_patients: 500, storage_gb: 50, voice_minutes_month: 120, reconstructions_3d_month: 5, whatsapp_messages_month: 500, ai_credits_month: 2_000 }), { key: 'whatsapp.own_number', enabled: true }],
  });
  const pro = await run<P>('platform.plan.create', {
    code: 'pro-3d', name: 'Pro 3D', priceMonthlyCents: 49_900, priceAnnualCents: 499_000, trialDays: 14, status: 'active', displayOrder: 2,
    description: 'até 3 profissionais',
    entitlements: [...modules(all), ...limits({ seats: 3, units: 1, active_patients: null, storage_gb: 200, voice_minutes_month: 600, reconstructions_3d_month: 40, whatsapp_messages_month: 2_000, ai_credits_month: 10_000 }), { key: 'whatsapp.platform_number', enabled: true }, { key: 'whatsapp.own_number', enabled: true }],
  });
  await run<P>('platform.plan.create', {
    code: 'clinica', name: 'Clínica', priceMonthlyCents: 89_900, priceAnnualCents: 899_000, trialDays: 14, status: 'active', displayOrder: 3,
    description: 'até 10 profissionais',
    entitlements: [...modules([...all, 'marketing_ai', 'multi_units', 'api']), ...limits({ seats: 10, units: 5, active_patients: null, storage_gb: 1_000, voice_minutes_month: 3_000, reconstructions_3d_month: 200, whatsapp_messages_month: 10_000, ai_credits_month: 50_000 }), { key: 'whatsapp.platform_number', enabled: true }, { key: 'whatsapp.own_number', enabled: true }],
  });
  const student = await run<P>('platform.plan.create', {
    code: 'estudante', name: 'Estudante', priceMonthlyCents: 5_900, priceAnnualCents: 59_000, status: 'active', displayOrder: 4, visibility: 'hidden',
    description: 'Anatomia 3D · alunos',
    entitlements: [...modules(['studio_3d', 'ar_live']), ...limits({ seats: 1, units: 1, active_patients: 20, storage_gb: 5, reconstructions_3d_month: 2 })],
  });
  await run<P>('platform.plan.create', {
    code: 'fundador', name: 'Fundador', priceMonthlyCents: 19_900, priceAnnualCents: 199_000, status: 'active', displayOrder: 5, visibility: 'promotional', promoLabel: 'preço travado 24 meses', basePlanId: pro.id,
    availableUntil: '2027-01-31T23:59:59-03:00',
    entitlements: [...modules(all), ...limits({ seats: 3, units: 1, active_patients: null, storage_gb: 200, voice_minutes_month: 600, reconstructions_3d_month: 40, whatsapp_messages_month: 2_000, ai_credits_month: 10_000 }), { key: 'whatsapp.platform_number', enabled: true }],
  });
  await run<P>('platform.plan.create', {
    code: 'pacote-verao', name: 'Pacote Verão', priceMonthlyCents: 34_900, priceAnnualCents: 349_000, status: 'draft', displayOrder: 6, visibility: 'promotional', promoLabel: 'pacote por datas', basePlanId: pro.id,
    availableFrom: '2026-12-01T00:00:00-03:00', availableUntil: '2027-03-31T23:59:59-03:00',
    entitlements: [...modules(['beauty_plan', 'passport', 'secretary_ai', 'care_ai', 'face_ai', 'copilot']), ...limits({ seats: 2, units: 1, whatsapp_messages_month: 1_000, ai_credits_month: 5_000 })],
  });

  // ── Promo codes and links ────────────────────────────────────────────────────────
  type C = { id: string };
  const fundador = await run<C>('platform.promo_code.create', { code: 'FUNDADOR30', description: '30% por 3 meses', discountKind: 'percent', percentBp: 3_000, durationCycles: 3, maxRedemptions: 500, validUntil: '2027-01-31T23:59:59-03:00', firstPurchaseOnly: true });
  await run('platform.promo_code.create', { code: 'INDICA50', description: 'R$ 50 no 1º mês', discountKind: 'fixed', amountOffCents: 5_000, durationCycles: 1 });
  await run('platform.promo_code.create', { code: 'CURSOHOF', description: 'Estudante 60 dias', discountKind: 'percent', percentBp: 10_000, durationCycles: 2, maxRedemptions: 100, planIds: [student.id], validUntil: '2027-03-30T23:59:59-03:00' });
  await run('platform.promo_code.create', { code: 'CONGRESSO26', description: 'Pro 3D 2 meses grátis', discountKind: 'percent', percentBp: 10_000, durationCycles: 2, maxRedemptions: 50, planIds: [pro.id], validUntil: '2026-12-15T23:59:59-03:00' });
  await run('platform.promo_link.create', { promoCodeId: fundador.id, utmSource: 'whatsapp', utmCampaign: 'fundador', ref: 'agente-lucas' });

  // ── Clínica Aurora with two units, owner invited and accepted ───────────────────
  const aurora = await run<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>('platform.organization.create', {
    name: 'Clínica Aurora', legalName: 'Clínica Aurora Estética Ltda', cnpj: '11.222.333/0001-81',
    clinics: [{ name: 'Aurora Centro', city: 'São Paulo', region: 'SP' }, { name: 'Aurora Jardins', city: 'São Paulo', region: 'SP' }],
    owner: { email: 'marina@aurora.local', displayName: 'Dra. Marina Alves' },
  });
  const orgId = aurora.organizationId;
  const [centro, jardins] = aurora.clinicIds as [string, string];
  const accept = async (link: string, displayName: string) => {
    const token = /convite\/([\w-]+)/.exec(link)![1]!;
    const password = credentialFor(await invitationEmail(token)).password;
    await run('auth.invitation.accept', { token, displayName, password }, {}, null as unknown as Actor);
  };
  await accept(aurora.ownerInvitationLink, 'Dra. Marina Alves');
  const roles = await run<{ items: { id: string; systemKey: string | null }[] }>('team.role.list', {}, { orgId });
  const role = (k: string) => roles.items.find((r) => r.systemKey === k)!.id;
  const staff: [string, string, string, string, string[]][] = [
    ['carla@aurora.local', 'Carla Nunes', 'Gerente da unidade', 'unit_manager', [centro]],
    ['rafael@aurora.local', 'Dr. Rafael Mendes', 'Cirurgião-dentista', 'professional', [centro, jardins]],
    ['bianca@aurora.local', 'Bianca Moura', 'Recepção', 'reception', [jardins]],
    ['lucas@aurora.local', 'Lucas Ferreira', 'Financeiro', 'finance', []],
  ];
  for (const [email, name, title, systemKey, clinicIds] of staff) {
    const inv = await run<{ link: string }>('team.invitation.create', { email, displayName: name, title, roleId: role(systemKey), clinicIds }, { orgId });
    await accept(inv.link, name);
  }
  // A platform-team member (support) with the support template.
  const platformRoles = await run<{ items: { id: string; systemKey: string | null; permissions: { permissionKey: string }[] }[] }>('team.role.list', {});
  const support = platformRoles.items.find((r) => r.systemKey === 'platform_support')!;
  const supportInv = await run<{ link: string }>('team.invitation.create', { email: 'suporte@altera.local', displayName: 'Carla Suporte', roleId: support.id });
  await accept(supportInv.link, 'Carla Suporte');
  for (const email of ['marina@aurora.local', ...staff.map((s) => s[0]), 'suporte@altera.local']) {
    const id = await withContext(rt.db, { scope: 'system' }, (tx) => findUserIdByEmail(tx, rt.crypto, email));
    if (id) await enrollDevTotp(id, email);
  }

  // Build 4: support center (categories, SLAs, macros, help articles, the support roster).
  await seedSupport(run, await withContext(rt.db, { scope: 'system' }, (tx) => findUserIdByEmail(tx, rt.crypto, 'suporte@altera.local')));

  // ── Subscription with the founder promo ─────────────────────────────────────────
  await run('platform.subscription.create', { organizationId: orgId, planId: pro.id, billingCycle: 'monthly', promoCode: 'FUNDADOR30', startTrial: false });
  // A second, smaller clinic on Solo (trial).
  const sorriso = await run<{ organizationId: string }>('platform.organization.create', {
    name: 'Sorriso Vivo', clinics: [{ name: 'Sorriso Vivo Moema', city: 'São Paulo', region: 'SP' }], owner: { email: 'dono@sorriso.local', displayName: 'Dr. Paulo Souza' },
  });
  await run('platform.subscription.create', { organizationId: sorriso.organizationId, planId: solo.id, billingCycle: 'annual' });
  // Build 4 — partners and affiliates (screen 16)
  await (await import('./seed-partners')).seedPartners(run, { accept, enroll: async (email) => { const id = await withContext(rt.db, { scope: 'system' }, (tx) => findUserIdByEmail(tx, rt.crypto, email)); if (id) await enrollDevTotp(id, email); } });
  // Build 4 — growth (screens 14 and 17)
  await seedGrowth({ run, accept, mailer, enroll: async (email) => { const id = await withContext(rt.db, { scope: 'system' }, (tx) => findUserIdByEmail(tx, rt.crypto, email)); if (id) await enrollDevTotp(id, email); return id; } });
  // Build 4 — the clinic's disputes and payouts (/financeiro/recebimentos)
  await seedPayments(rt.db, orgId, centro);
  // ── Build 2: clinical core and scope modules ─────────────────────────────────────
  const idOf = async (email: string) => (await withContext(rt.db, { scope: 'system' }, (tx) => findUserIdByEmail(tx, rt.crypto, email)))!;
  await seedBuild2({
    services,
    run: (id, input, tenant, actor) => run(id, input, tenant ?? {}, actor ?? founder),
    orgId,
    clinics: { centro, jardins },
    actors: {
      founder,
      owner: seedActor(await idOf('marina@aurora.local')),
      unitManager: seedActor(await idOf('carla@aurora.local')),
      professional: seedActor(await idOf('rafael@aurora.local')),
      reception: seedActor(await idOf('bianca@aurora.local')),
      finance: seedActor(await idOf('lucas@aurora.local')),
    },
    data: {},
  });
  console.log('Development data created.');
}

if (ON_SERVER) {
  // Build 6A · one line per demo account, read and saved (root only) by infra/scripts/demo-data.sh.
  const roles: Record<string, string> = {
    'marina@aurora.local': 'dona da clínica', 'carla@aurora.local': 'gerente da unidade', 'rafael@aurora.local': 'profissional',
    'bianca@aurora.local': 'recepção', 'lucas@aurora.local': 'financeiro', 'suporte@altera.local': 'suporte da plataforma',
  };
  for (const [email, c] of serverCredentials) {
    console.log(['AF_DEMO_ACCOUNT', [email, roles[email] ?? 'conta de demonstração', c.password, c.totpSecret, totpUri(c.totpSecret, email)].join('\t')].join(' '));
  }
} else {
  console.log('');
  console.log('  Sign in at the web app with any of these accounts:');
  console.log(`    ${FOUNDER_EMAIL} (Founder), marina@aurora.local (owner), carla@aurora.local (unit manager),`);
  console.log('    rafael@aurora.local (professional), bianca@aurora.local (reception), lucas@aurora.local (finance),');
  console.log('    suporte@altera.local (platform support)');
  console.log(`  Password: ${DEV_PASSWORD}`);
  console.log(`  TOTP secret (add it to an authenticator app): ${DEV_TOTP_SECRET}`);
  console.log(`  ${totpUri(DEV_TOTP_SECRET, 'dev accounts')}`);
}
await rt.database.close();
