import { createDatabase, listen, newId, withContext, type Database } from '@af/db';
import { cloneTestDatabase } from '@af/db/test-clone';
import { sql } from 'drizzle-orm';
import {
  AppError,
  FieldEncryption,
  MemoryChallengeStore,
  MemoryMailer,
  NotConnectedPaymentProvider,
  PermissionEngine,
  SpendGuard,
  actorFromToken,
  configurePasswordHashing,
  createUser,
  currentTotp,
  defaultCoreConfig,
  executeAction,
  registry,
  syncPermissionCatalog,
  type Actor,
  type Effects,
  type Services,
  type Tenant,
  // Build 2 (platform)
  MemoryJobEnqueuer,
  MemoryObjectStorage,
  MemoryRealtime,
  ScriptedAiClient,
} from '../src/index';

configurePasswordHashing({ memoryCost: 4096, timeCost: 2 });

// A fixed key ring for tests (every test database is cloned from the same template).
export const TEST_KEK = Buffer.alloc(32, 7);
export const TEST_BLIND = Buffer.alloc(32, 9);
export const TEST_SECRET = Buffer.alloc(32, 3);
export const STRONG_PASSWORD = 'correct horse battery staple 42';

export interface Harness {
  readonly services: Services;
  readonly mailer: MemoryMailer;
  readonly database: Database;
  readonly adminUrl: string;
  // Build 2 (platform): in-memory adapters the tests inspect.
  readonly storage: MemoryObjectStorage;
  readonly jobs: MemoryJobEnqueuer;
  readonly realtime: MemoryRealtime;
  readonly ai: ScriptedAiClient;
  /** Moves the clock forward (TOTP steps can only be used once). */
  advance(ms: number): void;
  close(): Promise<void>;
}

export async function createHarness(prefix: string): Promise<Harness> {
  const { appUrl, adminUrl } = await cloneTestDatabase(prefix);
  const database = createDatabase({ url: appUrl, max: 8, applicationName: `test-${prefix}` });
  let offset = 0;
  const now = () => new Date(Date.now() + offset);
  const crypto = new FieldEncryption(database.db, { keks: new Map([['test-kek', TEST_KEK]]), activeKekId: 'test-kek', blindIndexKey: TEST_BLIND });
  await crypto.init();
  const permissions = new PermissionEngine(database.db);
  const listener = listen(appUrl, 'af_perm_invalidate', (p) => permissions.invalidate(p));
  const mailer = new MemoryMailer();
  await syncPermissionCatalog(database.db);
  const storage = new MemoryObjectStorage();
  const jobs = new MemoryJobEnqueuer();
  const realtime = new MemoryRealtime();
  const ai = new ScriptedAiClient();
  const services: Services = {
    db: database.db,
    permissions,
    crypto,
    mailer,
    config: defaultCoreConfig({ secretKey: TEST_SECRET, environment: 'test' }),
    spend: new SpendGuard(database.db),
    challenges: new MemoryChallengeStore(),
    payments: new NotConnectedPaymentProvider(),
    now,
    storage,
    jobs,
    realtime,
    ai,
  };
  return {
    services,
    mailer,
    database,
    adminUrl,
    storage,
    jobs,
    realtime,
    ai,
    advance: (ms) => {
      offset += ms;
    },
    close: async () => {
      await listener.close();
      await database.close();
    },
  };
}

let ipSeq = 0;
export function request() {
  ipSeq++;
  return { requestId: newId(), ip: `10.0.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`, userAgent: 'vitest Chrome/130 Macintosh', deviceUuid: null as string | null };
}

export interface Session {
  token: string;
  actor: Actor;
  userId: string;
  totpSecret: string | null;
  deviceUuid: string;
}

/** Calls an action exactly as the API would, as `session` (or anonymously). */
export async function call<T = Record<string, unknown>>(
  h: Harness,
  id: string,
  input: unknown,
  opts: { session?: Session | null; tenant?: Partial<Tenant>; deviceUuid?: string | null; rawBody?: Buffer } = {},
): Promise<T & { __effects: Effects }> {
  const action = registry.get(id);
  if (!action) throw new Error(`unknown action ${id}`);
  let actor: Actor | null = null;
  if (opts.session) {
    actor = await actorFromToken(h.services, opts.session.token, opts.session.actor.sessionKind);
    if (!actor) throw new AppError('unauthenticated');
  }
  const req = { ...request(), deviceUuid: opts.deviceUuid ?? opts.session?.deviceUuid ?? null };
  const res = await executeAction(action, input, {
    services: h.services,
    actor,
    tenant: { orgId: opts.tenant?.orgId ?? null, clinicId: opts.tenant?.clinicId ?? null },
    request: req,
    locale: 'pt-BR',
    rawBody: opts.rawBody ?? null,
  });
  return Object.assign(res.output as object, { __effects: res.effects }) as T & { __effects: Effects };
}

export async function expectCode(p: Promise<unknown>, code: string): Promise<AppError> {
  try {
    await p;
  } catch (error) {
    if (error instanceof AppError && error.code === code) return error;
    throw new Error(`expected ${code}, got ${error instanceof AppError ? `${error.code} ${JSON.stringify(error.details)}` : String(error)}`, { cause: error });
  }
  throw new Error(`expected ${code}, but the call succeeded`);
}

/** Signs in with password + TOTP, enrolling TOTP first if needed. */
export async function signIn(h: Harness, email: string, password = STRONG_PASSWORD, known?: { totpSecret: string | null }): Promise<Session> {
  const deviceUuid = crypto.randomUUID();
  const first = await call<{ state: string }>(h, 'auth.sign_in', { email, password, client: 'web' }, { deviceUuid });
  const pending = first.__effects.session;
  if (!pending || pending === 'clear') throw new Error('no pending session');
  const pendingActor = (await actorFromToken(h.services, pending.token, 'web'))!;
  const pendingSession: Session = { token: pending.token, actor: pendingActor, userId: pendingActor.userId, totpSecret: null, deviceUuid };
  if (first.state === 'mfa_setup_required') {
    const setup = await call<{ factorId: string; secret: string }>(h, 'auth.enroll.totp_start', {}, { session: pendingSession });
    h.advance(31_000);
    const done = await call(h, 'auth.enroll.totp_confirm', { factorId: setup.factorId, code: currentTotp(setup.secret, h.services.now()) }, { session: pendingSession });
    const s = done.__effects.session;
    if (!s || s === 'clear') throw new Error('no session');
    const actor = (await actorFromToken(h.services, s.token, 'web'))!;
    return { token: s.token, actor, userId: actor.userId, totpSecret: setup.secret, deviceUuid };
  }
  if (!known?.totpSecret) throw new Error('TOTP secret needed for an enrolled account');
  h.advance(31_000);
  const done = await call(h, 'auth.mfa.verify', { method: 'totp', code: currentTotp(known.totpSecret, h.services.now()) }, { session: pendingSession });
  const s = done.__effects.session;
  if (!s || s === 'clear') throw new Error('no session');
  const actor = (await actorFromToken(h.services, s.token, 'web'))!;
  return { token: s.token, actor, userId: actor.userId, totpSecret: known.totpSecret, deviceUuid };
}

/** Re-authenticates (step-up) with the next TOTP code. */
export async function stepUp(h: Harness, s: Session): Promise<void> {
  h.advance(31_000);
  await call(h, 'auth.step_up', { method: 'totp', code: currentTotp(s.totpSecret!, h.services.now()) }, { session: s });
}

export async function makeUser(h: Harness, email: string, displayName: string, password = STRONG_PASSWORD): Promise<string> {
  return withContext(h.services.db, { scope: 'system' }, (tx) => createUser(tx, h.services.crypto, { email, displayName, password }));
}

export async function makeFounder(h: Harness, email = 'founder@example.com'): Promise<Session> {
  const { bootstrapFounder } = await import('../src/index');
  await bootstrapFounder(h.services, { email, displayName: 'Patrick Founder', password: STRONG_PASSWORD });
  const s = await signIn(h, email);
  await stepUp(h, s);
  return s;
}

export async function auditCount(h: Harness, where: { action: string; outcome?: string }): Promise<number> {
  const r = await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.execute<{ n: number }>(sql`select count(*)::int as n from audit_events where action = ${where.action} ${where.outcome ? sql`and outcome = ${where.outcome}` : sql``}`),
  );
  return Number(r.rows[0]?.n ?? 0);
}
