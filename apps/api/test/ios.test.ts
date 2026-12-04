/**
 * Build 5B · the iPhone/iPad app over HTTP (contracts.md §8): the app's requests carry `X-Client: ios/<version>`,
 * a bearer token and the installation's `X-Device-Id`. These tests drive the exact flows of the app's sign-in,
 * profile, token rotation, AI proposals and scan validation; the web keeps its own shapes on the same paths.
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  apnsConfigFromEnv,
  bootstrapFounder,
  configureApns,
  currentTotp,
  deliverNotification,
} from '@af/core';
import { withContext } from '@af/db';
import { ApnsSender, RoutingPushSender, processStoredObject, type MalwareScanner } from '@af/platform';
import { startApnsDouble, type ApnsDouble } from '@af/testing';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAfscan } from '../../../packages/core/test/afscan-fixture';
import { SoftwareAuthenticator } from '../../../packages/core/test/authenticator';
import { Browser, browserSignIn, createTestApi, type TestApi } from './setup';

const PASSWORD = 'correct horse battery staple 42';
let api: TestApi;
let founder: Browser;
let orgId: string;
let clinicId: string;

/** The app: one installation (X-Device-Id), its bearer token and X-Client. */
class App {
  readonly device = randomUUID();
  access: string | null = null;
  refresh: string | null = null;
  constructor(readonly ip = `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`) {}
  async req(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<LightMyRequestResponse> {
    return api.app.inject({
      method: method as 'GET',
      url,
      remoteAddress: this.ip,
      headers: {
        'x-client': 'ios/1.0.0',
        'x-device-id': this.device,
        'user-agent': 'AlteraFacies/1.0 (iPhone; iOS 26.1)',
        ...(this.access ? { authorization: `Bearer ${this.access}` } : {}),
        ...(body !== undefined
          ? { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }
          : {}),
        ...headers,
      },
      ...(body !== undefined ? { payload: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}),
    });
  }
  keep(r: LightMyRequestResponse) {
    const out = r.json<{ tokens: { accessToken: string; refreshToken: string } }>();
    this.access = out.tokens.accessToken;
    this.refresh = out.tokens.refreshToken;
    return out;
  }
}

/** Waits for the next 30-second TOTP step (codes are single-use). */
const nextStep = () => new Promise((r) => setTimeout(r, 30_000 - (Date.now() % 30_000) + 50));

let ownerSecret = '';
let ownerCodes: string[] = [];
const owner = new App();

beforeAll(async () => {
  api = await createTestApi('apiios');
  await bootstrapFounder(api.runtime.services, {
    email: 'founder@example.com',
    displayName: 'Founder',
    password: PASSWORD,
  });
  founder = new Browser(api);
  await browserSignIn(founder, 'founder@example.com', PASSWORD);
  const created = await founder.req('POST', '/v1/founder/organizations', {
    name: 'Clínica Aurora',
    clinics: [{ name: 'Centro' }, { name: 'Jardins' }],
    owner: { email: 'owner@aurora.com.br', displayName: 'Dra. Marina' },
  });
  if (created.statusCode !== 201) throw new Error(created.body);
  const o = created.json<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>();
  orgId = o.organizationId;
  clinicId = o.clinicIds[0]!;
  const accept = await new Browser(api).req('POST', '/v1/auth/invitations/accept', {
    token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1],
    displayName: 'Dra. Marina',
    password: PASSWORD,
  });
  if (accept.statusCode >= 300) throw new Error(accept.body);
}, 180_000);
afterAll(() => api.close());

describe('sign-in as a challenge (the app) — the web keeps its own flow on the same path', () => {
  it('the web gets its sign-in state; the app gets an enrollment challenge when 2FA is missing', async () => {
    const web = await new Browser(api).req('POST', '/v1/auth/sign-in', {
      email: 'owner@aurora.com.br',
      password: PASSWORD,
    });
    expect(web.json()).toMatchObject({ state: 'mfa_setup_required' });
    expect(web.json()).not.toHaveProperty('challengeId');

    const r = await owner.req('POST', '/v1/auth/sign-in', {
      email: 'owner@aurora.com.br',
      password: PASSWORD,
      deviceName: 'iPhone de Marina',
    });
    expect(r.statusCode).toBe(200);
    const c = r.json<{
      status: string;
      challengeId: string;
      methods: string[];
      enrollment: { secret: string; otpauthURI: string; digits: number; period: number };
      expiresAt: string;
    }>();
    expect(c).toMatchObject({
      status: 'enrollment_required',
      methods: ['totp'],
      enrollment: { digits: 6, period: 30 },
    });
    expect(c.enrollment.otpauthURI).toMatch(/^otpauth:\/\/totp\//);
    expect(Date.parse(c.expiresAt)).toBeGreaterThan(Date.now());
    // The challenge cannot reach anything else.
    const blocked = await api.app.inject({
      url: '/v1/me',
      headers: {
        authorization: `Bearer ${c.challengeId}`,
        'x-device-id': owner.device,
        'x-client': 'ios/1.0.0',
      },
    });
    expect(blocked.statusCode).toBe(403);
    // A wrong first code is refused with the app's code; the right one finishes the enrollment.
    const wrong = await owner.req('POST', '/v1/auth/2fa/totp/enroll', {
      challengeId: c.challengeId,
      code: '000000',
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('invalid_code');
    const done = await owner.req('POST', '/v1/auth/2fa/totp/enroll', {
      challengeId: c.challengeId,
      code: currentTotp(c.enrollment.secret),
    });
    expect(done.statusCode).toBe(200);
    const result = owner.keep(done) as unknown as {
      user: { email: string; isFounder: boolean; displayName: string };
      memberships: {
        organizationId: string;
        clinicId: string;
        clinicName: string;
        timeZone: string;
        permissions: string[];
      }[];
      recoveryCodes: string[];
      remainingRecoveryCodes: number | null;
    };
    expect(result.user).toMatchObject({
      email: 'owner@aurora.com.br',
      isFounder: false,
      displayName: 'Dra. Marina',
    });
    expect(result.recoveryCodes).toHaveLength(10);
    expect(result.memberships.map((m) => m.clinicName)).toEqual(['Centro', 'Jardins']);
    expect(result.memberships[0]).toMatchObject({
      organizationId: orgId,
      clinicId,
      timeZone: 'America/Sao_Paulo',
    });
    expect(result.memberships[0]!.permissions).toEqual(
      expect.arrayContaining([
        'clinical.session.read',
        'files.scan_package.upload',
        'face3d.reconstruction.create',
        'emergency.assist.use',
      ]),
    );
    ownerSecret = c.enrollment.secret;
    ownerCodes = result.recoveryCodes;
  });

  it('GET /me answers the person and their units', async () => {
    const r = await owner.req('GET', '/v1/me');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      user: { email: 'owner@aurora.com.br' },
      memberships: [{ clinicName: 'Centro' }, { clinicName: 'Jardins' }],
    });
  });

  it('asks for the second factor; wrong codes, other installations and expired challenges are refused', async () => {
    const app = new App();
    const r = await app.req('POST', '/v1/auth/sign-in', { email: 'owner@aurora.com.br', password: PASSWORD });
    const c = r.json<{ status: string; challengeId: string; methods: string[]; enrollment: unknown }>();
    expect(c).toMatchObject({
      status: 'second_factor_required',
      methods: expect.arrayContaining(['totp', 'recovery_code']),
      enrollment: null,
    });
    expect(c.methods).not.toContain('webauthn');
    const wrong = await app.req('POST', '/v1/auth/2fa/totp/verify', {
      challengeId: c.challengeId,
      code: '000000',
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('invalid_code');
    const thief = await new App().req('POST', '/v1/auth/2fa/totp/verify', {
      challengeId: c.challengeId,
      code: currentTotp(ownerSecret),
    });
    expect(thief.json().error.code).toBe('device_mismatch');
    const unknown = await app.req('POST', '/v1/auth/2fa/totp/verify', {
      challengeId: 'not-a-challenge',
      code: '123456',
    });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json().error.code).toBe('challenge_expired');
    // A recovery code signs in and is used up.
    const rec = await app.req('POST', '/v1/auth/2fa/recovery-code/verify', {
      challengeId: c.challengeId,
      code: ownerCodes[0]!,
    });
    expect(rec.statusCode).toBe(200);
    expect(rec.json()).toMatchObject({ remainingRecoveryCodes: 9, recoveryCodes: null });
    const again = await new App().req('POST', '/v1/auth/sign-in', {
      email: 'owner@aurora.com.br',
      password: PASSWORD,
    });
    const reused = await new App().req('POST', '/v1/auth/2fa/recovery-code/verify', {
      challengeId: again.json<{ challengeId: string }>().challengeId,
      code: ownerCodes[0]!,
    });
    expect(reused.statusCode).toBeGreaterThanOrEqual(400);
    // The used challenge is gone.
    const replay = await app.req('POST', '/v1/auth/2fa/recovery-code/verify', {
      challengeId: c.challengeId,
      code: ownerCodes[1]!,
    });
    expect(replay.json().error.code).toBe('challenge_expired');
  });

  it('signs in with a passkey (ASAuthorization assertion)', async () => {
    // Registered from the app's security settings (signed in, recent session).
    const key = new SoftwareAuthenticator();
    const opts = await owner.req(
      'POST',
      '/v1/account/security/passkeys/options',
      {},
      { 'idempotency-key': randomUUID() },
    );
    expect(opts.statusCode, opts.body).toBeLessThan(300);
    const reg = await owner.req(
      'POST',
      '/v1/account/security/passkeys',
      {
        response: key.register(opts.json<{ options: { challenge: string } }>().options),
        name: 'iPhone de Marina',
      },
      { 'idempotency-key': randomUUID() },
    );
    expect(reg.statusCode, reg.body).toBeLessThan(300);

    const app = new App();
    const c = (
      await app.req('POST', '/v1/auth/sign-in', { email: 'owner@aurora.com.br', password: PASSWORD })
    ).json<{ challengeId: string; methods: string[] }>();
    expect(c.methods).toContain('passkey');
    const o = await app.req('POST', '/v1/auth/2fa/passkey/options', { challengeId: c.challengeId });
    expect(o.statusCode).toBe(200);
    const options = o.json<{
      challenge: string;
      relyingPartyId: string;
      allowCredentialIds: string[];
      timeoutMs: number;
    }>();
    expect(options).toMatchObject({ relyingPartyId: 'localhost', allowCredentialIds: [key.id] });
    const a = key.authenticate({ challenge: options.challenge });
    const assertion = {
      credentialId: a.id,
      clientDataJSON: a.response.clientDataJSON,
      authenticatorData: a.response.authenticatorData,
      signature: a.response.signature,
      userHandle: null,
    };
    // The WebAuthn challenge is single-use and bound to this sign-in challenge.
    const elsewhere = await new App().req('POST', '/v1/auth/2fa/passkey/verify', {
      challengeId: c.challengeId,
      assertion,
    });
    expect(elsewhere.json().error.code).toBe('device_mismatch');
    const ok = await app.req('POST', '/v1/auth/2fa/passkey/verify', {
      challengeId: c.challengeId,
      assertion,
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ user: { email: 'owner@aurora.com.br' } });
  });

  it('signs in with the authenticator code', async () => {
    await nextStep();
    const app = new App();
    const c = (
      await app.req('POST', '/v1/auth/sign-in', { email: 'owner@aurora.com.br', password: PASSWORD })
    ).json<{ challengeId: string }>();
    const ok = await app.req('POST', '/v1/auth/2fa/totp/verify', {
      challengeId: c.challengeId,
      code: currentTotp(ownerSecret),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      remainingRecoveryCodes: null,
      recoveryCodes: null,
      user: { email: 'owner@aurora.com.br' },
    });
  }, 45_000);

  it('wrong passwords are refused without revealing the account', async () => {
    const r = await new App().req('POST', '/v1/auth/sign-in', {
      email: 'owner@aurora.com.br',
      password: 'nope nope nope',
    });
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('invalid_credentials');
    const missing = await new App().req(
      'POST',
      '/v1/auth/sign-in',
      { email: 'x@y.com', password: PASSWORD },
      { 'x-device-id': 'not-a-uuid' },
    );
    expect(missing.statusCode).toBe(400);
  });

  it('rotates refresh tokens per installation; a reused refresh token ends that session', async () => {
    const app = new App();
    const c = (
      await app.req('POST', '/v1/auth/sign-in', { email: 'owner@aurora.com.br', password: PASSWORD })
    ).json<{ challengeId: string }>();
    app.keep(
      await app.req('POST', '/v1/auth/2fa/recovery-code/verify', {
        challengeId: c.challengeId,
        code: ownerCodes[2]!,
      }),
    );
    const before = app.refresh!;
    const r = await app.req('POST', '/v1/auth/token/refresh', { refreshToken: before });
    expect(r.statusCode).toBe(200);
    const pair = r.json<{
      accessToken: string;
      refreshToken: string;
      accessTokenExpiresAt: string;
      refreshTokenExpiresAt: string;
    }>();
    expect(pair.refreshToken).not.toBe(before);
    app.access = pair.accessToken;
    expect((await app.req('GET', '/v1/me')).statusCode).toBe(200);
    // Another installation cannot use it.
    const other = await new App().req('POST', '/v1/auth/token/refresh', { refreshToken: pair.refreshToken });
    expect(other.statusCode).toBe(401);
    // Replaying the rotated token means it leaked: the session ends, the app goes back to sign-in.
    const reuse = await app.req('POST', '/v1/auth/token/refresh', { refreshToken: before });
    expect(reuse.statusCode).toBe(401);
    expect((await app.req('GET', '/v1/me')).statusCode).toBe(401);
    // Other installations of the same person are untouched.
    expect((await owner.req('GET', '/v1/me')).statusCode).toBe(200);
  });
});

describe('profiles: the app shapes with the shared rules', () => {
  const tenant = () => ({ 'x-org-id': orgId, 'x-clinic-id': clinicId });
  let patientId = '';

  it('AI proposals carry summary and effects; confirming answers the proposal and its result', async () => {
    // A proposal the owner may confirm (the action is proposable and the owner holds its permission).
    const p = await owner.req(
      'POST',
      '/v1/patients',
      { fullName: 'Helena Duarte', contacts: [] },
      { ...tenant(), 'idempotency-key': randomUUID() },
    );
    expect(p.statusCode).toBe(201);
    patientId = p.json<{ id: string }>().id;
    // The app proposes (as the AI does) and a permitted human confirms: nothing runs before that (law 8).
    const proposal = {
      actionId: 'stock.products.create',
      input: { kind: 'toxin', name: 'Toxina A 100 U', stockUnit: 'U', quantityPerPackage: 100 },
      rationale: 'voice_clinic.dictation',
    };
    const created = await owner.req('POST', '/v1/ai/proposals', proposal, {
      ...tenant(),
      'idempotency-key': randomUUID(),
    });
    expect(created.statusCode, created.body).toBe(201);
    const p1 = created.json<{
      id: string;
      status: string;
      summary: string;
      effects: string[];
      cost: unknown;
    }>();
    expect(p1).toMatchObject({ status: 'pending', cost: null, actionId: 'stock.products.create' });
    expect(p1.summary.length).toBeGreaterThan(0);
    expect(p1.effects.length).toBeGreaterThan(0);
    expect(
      (await owner.req('GET', '/v1/products', undefined, tenant())).json<{ items: unknown[] }>().items,
    ).toHaveLength(0);
    const confirmed = await owner.req('POST', `/v1/ai/proposals/${p1.id}/confirm`, undefined, {
      ...tenant(),
      'idempotency-key': randomUUID(),
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json()).toMatchObject({
      proposal: { id: p1.id, status: 'executed' },
      result: { name: 'Toxina A 100 U' },
    });
    // The web keeps its own shape on the same path.
    const webShape = await owner.req('POST', '/v1/ai/proposals', proposal, {
      ...tenant(),
      'x-client': 'web',
    });
    expect(webShape.json()).toHaveProperty('actionSummary');
    expect(webShape.json()).not.toHaveProperty('effects');
    const p2 = webShape.json<{ id: string }>().id;
    const rejected = await owner.req(
      'POST',
      `/v1/ai/proposals/${p2}/reject`,
      { reason: 'editado' },
      tenant(),
    );
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json()).toMatchObject({ id: p2, status: 'rejected' });
    const missing = await owner.req(
      'POST',
      `/v1/ai/proposals/${randomUUID()}/reject`,
      { reason: 'editado' },
      tenant(),
    );
    expect(missing.statusCode).toBe(404);
  });

  it('stock lots answer only kinds the app knows', async () => {
    const r = await owner.req(
      'GET',
      `/v1/clinics/${clinicId}/stock/lots?limit=100&inStock=true`,
      undefined,
      tenant(),
    );
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ items: [], nextCursor: null });
  });

  it('standard photos answer only the three angles the mirror uses', async () => {
    const r = await owner.req(
      'GET',
      `/v1/patients/${patientId}/photos?kind=standardized&limit=30`,
      undefined,
      tenant(),
    );
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ items: [], nextCursor: null });
  });

  it('a damaged scan package is refused before anything is queued or charged; a valid one reaches the 3D rules', async () => {
    await owner.req(
      'POST',
      `/v1/patients/${patientId}/consents`,
      { purpose: 'face_capture', textVersion: '2026-11' },
      { ...tenant(), 'idempotency-key': randomUUID() },
    );
    const upload = async (bytes: Uint8Array) => {
      const buf = Buffer.from(bytes);
      const sha = createHash('sha256').update(buf).digest('hex');
      const c = await owner.req(
        'POST',
        '/v1/uploads',
        {
          kind: 'scan_package',
          patientId,
          contentType: 'application/vnd.afscan+zip',
          byteSize: buf.length,
          sha256: sha,
          metadata: {},
        },
        { ...tenant(), 'idempotency-key': randomUUID() },
      );
      expect(c.statusCode, c.body).toBe(201);
      const { uploadId } = c.json<{ uploadId: string }>();
      const part = await owner.req('PUT', `/v1/uploads/${uploadId}/parts/1`, buf, {
        ...tenant(),
        'x-content-sha256': sha,
      });
      expect(part.statusCode, part.body).toBe(200);
      const done = await owner.req(
        'POST',
        `/v1/uploads/${uploadId}/complete`,
        { parts: [part.json()] },
        { ...tenant(), 'idempotency-key': `complete-${uploadId}` },
      );
      expect(done.statusCode, done.body).toBe(200);
      const { objectId } = done.json<{ objectId: string }>();
      // The worker's pipeline (malware scan stubbed clean here; CI's contract job runs the real worker and ClamAV).
      const outcome = await processStoredObject(
        api.runtime.services,
        {
          scan: async (s: Readable) => {
            for await (const _ of s) void _;
            return { clean: true, engine: 'test', signature: null };
          },
        } satisfies MalwareScanner,
        objectId,
      );
      expect(outcome.status).toBe('available');
      return objectId;
    };
    const broken = buildAfscan({ frames: 2, face: (f, i) => i === 1 && (f.faceVertices = []) });
    const badId = await upload(broken);
    const r = await owner.req('POST', `/v1/scans/${badId}/process`, undefined, {
      ...tenant(),
      'idempotency-key': randomUUID(),
    });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toMatchObject({
      code: 'scan_package_invalid',
      details: { problems: [{ code: 'face_invalid', at: 'frames/0001_face.json:faceVertices' }] },
    });
    const n = await withContext(api.runtime.services.db, { scope: 'system' }, (tx) =>
      tx.execute(sql`select count(*)::int as n from face_reconstructions where scan_object_id = ${badId}`),
    );
    expect((n.rows[0] as { n: number }).n).toBe(0);
    const audit = await withContext(api.runtime.services.db, { scope: 'system' }, (tx) =>
      tx.execute(
        sql`select outcome from audit_events where action = 'scans.validate' and target_id = ${badId}`,
      ),
    );
    expect(audit.rows).toEqual([{ outcome: 'failure' }]);
    // A valid package passes validation and meets the shared 3D rules (no face engine in this test server).
    const goodId = await upload(buildAfscan());
    const ok = await owner.req('POST', `/v1/scans/${goodId}/process`, undefined, {
      ...tenant(),
      'idempotency-key': randomUUID(),
    });
    expect(ok.json().error?.code).not.toBe('scan_package_invalid');
  }, 60_000);

  it('the app learns when the server has checked an uploaded file; only the uploader can ask', async () => {
    const send = async (bytes: Uint8Array) => {
      const buf = Buffer.from(bytes);
      const sha = createHash('sha256').update(buf).digest('hex');
      const c = await owner.req(
        'POST',
        '/v1/uploads',
        {
          kind: 'scan_package',
          patientId,
          contentType: 'application/vnd.afscan+zip',
          byteSize: buf.length,
          sha256: sha,
          metadata: {},
        },
        { ...tenant(), 'idempotency-key': randomUUID() },
      );
      const { uploadId } = c.json<{ uploadId: string }>();
      const part = await owner.req('PUT', `/v1/uploads/${uploadId}/parts/1`, buf, {
        ...tenant(),
        'x-content-sha256': sha,
      });
      const before = await owner.req('GET', `/v1/uploads/${uploadId}/file`, undefined, tenant());
      expect(before.statusCode, before.body).toBe(409);
      expect(before.json().error.code).toBe('invalid_state');
      const done = await owner.req(
        'POST',
        `/v1/uploads/${uploadId}/complete`,
        { parts: [part.json()] },
        { ...tenant(), 'idempotency-key': `complete-${uploadId}` },
      );
      return { uploadId, objectId: done.json<{ objectId: string }>().objectId };
    };
    const scanner = (clean: boolean): MalwareScanner => ({
      scan: async (s: Readable) => {
        for await (const _ of s) void _;
        return { clean, engine: 'test', signature: clean ? null : 'Test.Signature' };
      },
    });

    const good = await send(buildAfscan());
    const checking = await owner.req('GET', `/v1/uploads/${good.uploadId}/file`, undefined, tenant());
    expect(checking.statusCode, checking.body).toBe(200);
    expect(checking.json()).toEqual({
      uploadId: good.uploadId,
      objectId: good.objectId,
      kind: 'scan_package',
      status: 'processing',
      reason: null,
    });
    await processStoredObject(api.runtime.services, scanner(true), good.objectId);
    const available = await owner.req('GET', `/v1/uploads/${good.uploadId}/file`, undefined, tenant());
    expect(available.json()).toMatchObject({ objectId: good.objectId, status: 'available', reason: null });

    const infected = await send(buildAfscan());
    await processStoredObject(api.runtime.services, scanner(false), infected.objectId);
    const refused = await owner.req('GET', `/v1/uploads/${infected.uploadId}/file`, undefined, tenant());
    expect(refused.json()).toMatchObject({ objectId: infected.objectId, status: 'quarantined' });
    expect(refused.json().reason).toEqual(expect.any(String));

    // Someone else's upload (here: handed to another account) and unknown uploads are simply not found.
    await withContext(api.runtime.services.db, { scope: 'system' }, (tx) =>
      tx.execute(
        sql`update uploads set user_id = (select u.id from users u where u.id <> uploads.user_id limit 1) where id = ${infected.uploadId}`,
      ),
    );
    const other = await owner.req('GET', `/v1/uploads/${infected.uploadId}/file`, undefined, tenant());
    expect(other.statusCode).toBe(404);
    const unknown = await owner.req('GET', `/v1/uploads/${randomUUID()}/file`, undefined, tenant());
    expect(unknown.statusCode).toBe(404);
  }, 60_000);
});

describe('native push (APNs) in the same device model as Web Push', () => {
  const TOPIC = 'com.example.clinic.app';
  const TOKEN = 'c'.repeat(64);
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  let double: ApnsDouble;
  beforeAll(async () => {
    double = await startApnsDouble({
      publicKeyPem: keys.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
      keyId: 'KEY1234567',
      teamId: 'TEAM123456',
      topics: [TOPIC],
      unregistered: ['d'.repeat(64)],
    });
  });
  afterAll(async () => {
    configureApns(apnsConfigFromEnv({}));
    await double.stop();
  });

  const sender = () =>
    new RoutingPushSender(
      { send: () => Promise.resolve({ ok: true as const }) },
      new ApnsSender({
        keyP8: keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
        keyId: 'KEY1234567',
        teamId: 'TEAM123456',
        endpoint: double.url,
      }),
    );
  const latestTest = async (userId: string) => {
    const r = await withContext(api.runtime.services.db, { scope: 'system' }, (tx) =>
      tx.execute(
        sql`select id from notifications where user_id = ${userId} and category = 'platform.test' order by created_at desc limit 1`,
      ),
    );
    return (r.rows[0] as { id: string }).id;
  };

  it('is reported off and refuses registration until configured', async () => {
    configureApns(apnsConfigFromEnv({}));
    expect((await owner.req('GET', '/v1/notifications/apns')).json()).toEqual({ enabled: false, topics: [] });
    const r = await owner.req(
      'POST',
      '/v1/notifications/devices/apns',
      { deviceToken: TOKEN, environment: 'sandbox', topic: TOPIC },
      { 'idempotency-key': randomUUID() },
    );
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('apns_not_configured');
  });

  it('registers the installation, sends the test push and opens the exact screen', async () => {
    configureApns({ enabled: true, topics: [TOPIC], missing: [] });
    expect((await owner.req('GET', '/v1/notifications/apns')).json()).toEqual({
      enabled: true,
      topics: [TOPIC],
    });
    const unknownApp = await owner.req(
      'POST',
      '/v1/notifications/devices/apns',
      { deviceToken: TOKEN, environment: 'sandbox', topic: 'com.other.app' },
      { 'idempotency-key': randomUUID() },
    );
    expect(unknownApp.statusCode).toBe(422);
    const r = await owner.req(
      'POST',
      '/v1/notifications/devices/apns',
      { deviceToken: TOKEN.toUpperCase(), environment: 'sandbox', topic: TOPIC },
      { 'idempotency-key': randomUUID() },
    );
    expect(r.statusCode, r.body).toBe(201);
    const device = r.json<{ id: string; label: string; platform: string; pushEnabled: boolean }>();
    expect(device).toMatchObject({
      label: 'Aplicativo · iPhone',
      platform: 'ios',
      status: 'active',
      pushEnabled: true,
    });
    // Registering the same token again keeps the same device.
    const again = await owner.req(
      'POST',
      '/v1/notifications/devices/apns',
      { deviceToken: TOKEN, environment: 'sandbox', topic: TOPIC },
      { 'idempotency-key': randomUUID() },
    );
    expect(again.json<{ id: string }>().id).toBe(device.id);
    // Listed with the person's other devices ("remover este aparelho").
    const list = await owner.req('GET', '/v1/notifications/devices');
    expect(list.json<{ items: { id: string; current: boolean }[] }>().items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: device.id, current: true })]),
    );
    // The test notification goes through APNs with the link of the screen to open.
    const me = (await owner.req('GET', '/v1/me')).json<{ user: { id: string } }>().user.id;
    const outcome = await deliverNotification(api.runtime.services, sender(), await latestTest(me));
    expect(outcome?.push.sent).toBe(1);
    expect(double.deliveries.at(-1)).toMatchObject({
      token: TOKEN,
      topic: TOPIC,
      payload: {
        link: '/conta/notificacoes',
        category: 'platform.test',
        aps: { alert: { title: 'Notificações ativadas neste aparelho' } },
      },
    });
  });

  it('an uninstalled app is marked expired and not sent to again', async () => {
    const app = new App();
    const c = (
      await app.req('POST', '/v1/auth/sign-in', { email: 'owner@aurora.com.br', password: PASSWORD })
    ).json<{ challengeId: string }>();
    app.keep(
      await app.req('POST', '/v1/auth/2fa/recovery-code/verify', {
        challengeId: c.challengeId,
        code: ownerCodes[3]!,
      }),
    );
    const r = await app.req(
      'POST',
      '/v1/notifications/devices/apns',
      { deviceToken: 'd'.repeat(64), environment: 'production', topic: TOPIC, label: 'iPad da recepção' },
      { 'idempotency-key': randomUUID() },
    );
    expect(r.statusCode, r.body).toBe(201);
    const me = (await app.req('GET', '/v1/me')).json<{ user: { id: string } }>().user.id;
    const outcome = await deliverNotification(api.runtime.services, sender(), await latestTest(me));
    expect(outcome?.push).toMatchObject({ failed: 1 });
    const status = await withContext(api.runtime.services.db, { scope: 'system' }, (tx) =>
      tx.execute(sql`select status from push_subscriptions where id = ${r.json<{ id: string }>().id}`),
    );
    expect(status.rows).toEqual([{ status: 'expired' }]);
  });
});
