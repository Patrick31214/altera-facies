// Smoke tests of the whole stack exactly as a server runs it (Build 6A), through Caddy with TLS on every host name.
// Run by the "Full stack" job of .github/workflows/ci.yml; no dependencies (Node 22: fetch, crypto).
//
//   node infra/ci/smoke.mjs <phase>
//     founder   — the Founder signs in for the first time and sets up two-step verification (TOTP)
//     stack     — host names, noindex, health, portal and site, e-mail in Mailpit, push subscription,
//                 malware refused (EICAR), the face engine's missing licensed file (status and 3D actions)
//     restored  — after restore.sh into a fresh stack: the Founder signs in again with the same factor
//
// Environment: APP_HOST, PORTAL_HOST, SITE_HOST, MAIL_HOST, FOUNDER_EMAIL, FOUNDER_PASSWORD, MAILPIT_UI_AUTH,
// DEMO_ACCOUNTS (the file demo-data.sh wrote), STATE_DIR (where the Founder's TOTP secret is kept between phases).
// NODE_EXTRA_CA_CERTS must point at Caddy's local root certificate.
import { createHmac, createHash, randomUUID, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const APP = `https://${env('APP_HOST')}`;
const PORTAL = `https://${env('PORTAL_HOST')}`;
const SITE = `https://${env('SITE_HOST')}`;
const MAIL = `https://${env('MAIL_HOST')}`;
const STATE = process.env.STATE_DIR ?? '.tmp/smoke';
mkdirSync(STATE, { recursive: true });

let failures = 0;
async function check(name, fn) {
  const started = Date.now();
  try {
    await fn();
    console.log(`  ✓ ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failures++;
    const lines = String(error?.stack ?? error)
      .split('\n')
      .slice(0, 6);
    // fetch failures hide the reason (TLS, refused connection) in the cause.
    if (error?.cause) lines.push(`cause: ${String(error.cause?.stack ?? error.cause).split('\n')[0]}`);
    console.log(`  ✗ ${name}\n    ${lines.join('\n    ')}`);
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}

// ── TOTP (RFC 6238, SHA-1, 6 digits, 30 s), as authenticator apps compute it ──
function base32(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
// A code is single-use per 30 s step on the server (replays are refused), across the phases (separate processes):
// the last step used is kept in STATE_DIR and the next code waits for a fresh step.
const STEP_FILE = join(STATE, 'totp-last-step');
async function totp(secret) {
  let lastStep = 0;
  try {
    lastStep = Number(readFileSync(STEP_FILE, 'utf8')) || 0;
  } catch {
    // First code of the run.
  }
  let step = Math.floor(Date.now() / 30_000);
  while (step <= lastStep) {
    await new Promise((r) => setTimeout(r, 1_000));
    step = Math.floor(Date.now() / 30_000);
  }
  writeFileSync(STEP_FILE, String(step));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// ── A browser-like client: cookies, CSRF header, device id ──
class Client {
  constructor(origin) {
    this.origin = origin;
    this.cookies = new Map();
    this.device = randomUUID();
  }
  async request(method, path, { json, body, headers = {} } = {}) {
    const csrf = this.cookies.get('__Host-af_csrf') ?? this.cookies.get('af_csrf');
    const res = await fetch(`${this.origin}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        origin: this.origin,
        'x-device-id': this.device,
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...(csrf && method !== 'GET' ? { 'x-csrf-token': decodeURIComponent(csrf) } : {}),
        ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : body,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(c) || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, headers: res.headers, data };
  }
  async ok(method, path, opts) {
    const r = await this.request(method, path, opts);
    assert(
      r.status >= 200 && r.status < 300,
      `${method} ${path}: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`,
    );
    return r.data;
  }
}

async function signIn(email, password, secret) {
  const c = new Client(APP);
  const r = await c.ok('POST', '/v1/auth/sign-in', { json: { email, password, client: 'web' } });
  if (r.state === 'mfa_required')
    await c.ok('POST', '/v1/auth/mfa/verify', { json: { method: 'totp', code: await totp(secret) } });
  else assert(r.state === 'active', `unexpected sign-in state ${r.state}`);
  return c;
}

// The demo owner (demo-data.sh): password and TOTP secret from the root-only file, copied for CI.
function demoOwner() {
  const demo = readFileSync(env('DEMO_ACCOUNTS'), 'utf8');
  const block = /marina@aurora\.local[^\n]*\n\s*senha: (\S+)\n\s*chave 2FA: (\S+)/.exec(demo);
  assert(block, 'the demo owner is in the demo accounts file');
  return [block[1], block[2]];
}

// A small, valid PDF (distinct per stack, so a restore can never pass with a stale bucket by chance).
let pdfBytes = null;
function cleanPdf() {
  if (pdfBytes) return pdfBytes;
  const saved = join(STATE, 'clean.pdf');
  try {
    pdfBytes = readFileSync(saved);
  } catch {
    const id = randomBytes(8).toString('hex');
    pdfBytes = Buffer.from(
      `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n` +
        `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n% smoke ${id}\ntrailer<</Root 1 0 R>>\n%%EOF\n`,
    );
    writeFileSync(saved, pdfBytes);
  }
  return pdfBytes;
}

// Resumable upload in one part, as the apps do; answers the stored object's id.
async function upload(c, orgId, bytes, contentType) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const headers = { 'x-org-id': orgId };
  const up = await c.ok('POST', '/v1/uploads', {
    json: { kind: 'message_attachment', contentType, byteSize: bytes.length, sha256 },
    headers,
  });
  const receipt = await c.ok('PUT', `/v1/uploads/${up.uploadId}/parts/1`, {
    body: bytes,
    headers: { ...headers, 'content-type': 'application/octet-stream', 'x-content-sha256': sha256 },
  });
  const done = await c.ok('POST', `/v1/uploads/${up.uploadId}/complete`, {
    json: { uploadId: up.uploadId, parts: [receipt] },
    headers,
  });
  return done.objectId;
}

// Waits (up to 2 minutes) until the ClamAV scan has decided, then answers the link request's response.
async function scanned(c, orgId, objectId) {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const r = await c.request('POST', `/v1/files/${objectId}/link`, {
      json: { variant: 'original' },
      headers: { 'x-org-id': orgId },
    });
    if (r.data?.error?.code !== 'file_not_ready') return r;
    assert(Date.now() < deadline, 'the scan did not finish within 2 minutes');
    await new Promise((res) => setTimeout(res, 2_000));
  }
}

async function assertServed(c, url, expected) {
  const res = await fetch(new URL(url, APP), { headers: { origin: APP } });
  assert(res.status === 200, `the file link answers HTTP ${res.status}`);
  const got = Buffer.from(await res.arrayBuffer());
  assert(got.equals(expected), `served ${got.length} bytes, not the uploaded ${expected.length}`);
}

const phase = process.argv[2];
console.log(`smoke: ${phase}`);

if (phase === 'founder') {
  await check(
    'the Founder signs in for the first time and must set up two-step verification (TOTP)',
    async () => {
      const c = new Client(APP);
      const r = await c.ok('POST', '/v1/auth/sign-in', {
        json: { email: env('FOUNDER_EMAIL'), password: env('FOUNDER_PASSWORD'), client: 'web' },
      });
      assert(r.state === 'mfa_setup_required', `2FA must be forced on the Founder (state: ${r.state})`);
      // Nothing else is reachable before the second factor exists.
      const blocked = await c.request('GET', '/v1/founder/face-engine');
      assert(
        blocked.status === 401 || blocked.status === 403,
        `founder routes must wait for 2FA (HTTP ${blocked.status})`,
      );
      const setup = await c.ok('POST', '/v1/auth/enroll/totp', { json: {} });
      const done = await c.ok('POST', '/v1/auth/enroll/totp/confirm', {
        json: { factorId: setup.factorId, code: await totp(setup.secret) },
      });
      assert(
        done.state === 'active' && done.recoveryCodes?.length >= 8,
        'two-step verification active, with recovery codes',
      );
      writeFileSync(join(STATE, 'founder-totp'), setup.secret, { mode: 0o600 });
      const session = await c.ok('GET', '/v1/auth/session');
      assert(session.user?.isFounder === true, 'the session is the Founder');
    },
  );
  await check('signing in again asks for the TOTP code and accepts it', async () => {
    await signIn(
      env('FOUNDER_EMAIL'),
      env('FOUNDER_PASSWORD'),
      readFileSync(join(STATE, 'founder-totp'), 'utf8'),
    );
  });
}

if (phase === 'stack') {
  const founderSecret = readFileSync(join(STATE, 'founder-totp'), 'utf8');

  await check('every host name answers over HTTPS with noindex on every response', async () => {
    for (const [url, expect] of [
      [`${APP}/entrar`, 200],
      [`${APP}/health`, 200],
      [`${PORTAL}/entrar`, 200],
      [`${PORTAL}/health`, 200],
      // The site's home sends each visitor to their language.
      [`${SITE}/`, 307],
      [`${SITE}/pt-br`, 200],
      [`${SITE}/robots.txt`, 200],
      [`${MAIL}/`, 401],
    ]) {
      const res = await fetch(url, { redirect: 'manual' });
      assert(res.status === expect, `${url}: HTTP ${res.status}, expected ${expect}`);
      assert(/noindex/.test(res.headers.get('x-robots-tag') ?? ''), `${url}: X-Robots-Tag noindex missing`);
      assert(/max-age=\d+/.test(res.headers.get('strict-transport-security') ?? ''), `${url}: HSTS missing`);
    }
    // Internal endpoints are not public.
    for (const origin of [APP, PORTAL, SITE])
      for (const path of ['/ready', '/metrics']) {
        const res = await fetch(`${origin}${path}`, { redirect: 'manual' });
        assert(res.status === 404, `${origin}${path} must not be public (HTTP ${res.status})`);
      }
    // HTTP is redirected to HTTPS.
    const plain = await fetch(`http://${env('APP_HOST')}/entrar`, { redirect: 'manual' });
    assert(
      plain.status === 308 || plain.status === 301,
      `HTTP must redirect to HTTPS (HTTP ${plain.status})`,
    );
  });

  await check('the public site and the patient portal render their pages', async () => {
    const site = await (await fetch(`${SITE}/pt-br`)).text();
    assert(/<html[^>]*lang="pt-BR"/i.test(site), 'site home in pt-BR');
    const portal = await (await fetch(`${PORTAL}/entrar`)).text();
    assert(/<html[^>]*lang="pt-BR"/i.test(portal), 'portal sign-in in pt-BR');
    const manifest = await fetch(`${PORTAL}/manifest.webmanifest`);
    assert(manifest.ok, `portal PWA manifest: HTTP ${manifest.status}`);
  });

  await check(
    'an e-mail from the platform arrives in the Mailpit test mailbox (and nowhere else)',
    async () => {
      const auth = `Basic ${Buffer.from(env('MAILPIT_UI_AUTH')).toString('base64')}`;
      const denied = await fetch(`${MAIL}/api/v1/messages`);
      assert(denied.status === 401, `the mailbox needs its login (HTTP ${denied.status})`);
      const c = new Client(APP);
      await c.ok('POST', '/v1/auth/password-reset', { json: { email: env('FOUNDER_EMAIL') } });
      const deadline = Date.now() + 60_000;
      for (;;) {
        const res = await fetch(
          `${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${env('FOUNDER_EMAIL')}`)}`,
          { headers: { authorization: auth } },
        );
        assert(res.ok, `Mailpit API: HTTP ${res.status}`);
        const found = await res.json();
        if (found.messages_count > 0) break;
        assert(Date.now() < deadline, 'the password-reset e-mail did not arrive in Mailpit within 60 s');
        await new Promise((r) => setTimeout(r, 2_000));
      }
    },
  );

  await check(
    'the face engine without its licensed file: the status says exactly what is missing; 3D actions explain it',
    async () => {
      const f = await signIn(env('FOUNDER_EMAIL'), env('FOUNDER_PASSWORD'), founderSecret);
      const status = await f.ok('GET', '/v1/founder/face-engine');
      assert(status.errorCode === 'face_engine_model_missing', `status errorCode: ${status.errorCode}`);
      assert(status.configured === false && status.reachable === false, 'the engine is not started');
      const r = await f.request('POST', '/v1/founder/face-engine/intake', {
        json: { paused: true, reason: 'Teste de fumaça do CI' },
        headers: { 'accept-language': 'pt-BR' },
      });
      assert(r.status === 503, `3D action: HTTP ${r.status}`);
      const e = r.data?.error;
      assert(e?.code === 'face_engine_model_missing', `3D action error code: ${e?.code}`);
      assert(/flame2023_Open\.pkl/.test(e?.message ?? ''), `pt-BR message names the file: ${e?.message}`);
      assert(!/Em breve/i.test(e?.message ?? ''), 'never "Em breve"');
      assert(
        e?.details?.statusPath === '/founder/motor-3d#motor',
        `links to the status: ${JSON.stringify(e?.details)}`,
      );
      // The Founder's status (server-rendered) names the missing file.
      const page = await f.request('GET', '/founder/motor-3d');
      assert(page.status === 200, `the Founder's 3D engine status page: HTTP ${page.status}`);
      assert(String(page.data).includes('flame2023_Open.pkl'), 'the status page names flame2023_Open.pkl');
    },
  );

  // The demo owner (demo-data.sh): a clinic account with its own random password and TOTP secret.
  const [ownerPassword, ownerSecret] = demoOwner();

  await check('the public development credentials never work on a server', async () => {
    const c = new Client(APP);
    const r = await c.request('POST', '/v1/auth/sign-in', {
      json: { email: 'marina@aurora.local', password: 'altera-dev-password-2026', client: 'web' },
    });
    assert(
      r.status === 401 || r.status === 400,
      `the development password must be refused (HTTP ${r.status})`,
    );
  });

  const owner = await signIn('marina@aurora.local', ownerPassword, ownerSecret);
  const session = await owner.ok('GET', '/v1/auth/session');
  const orgId = session.memberships.find((m) => m.organizationName === 'Clínica Aurora').organizationId;

  await check('a push subscription is stored with the server’s VAPID key', async () => {
    const config = await owner.ok('GET', '/v1/notifications/push/config');
    assert(
      JSON.stringify(config).match(/B[A-Za-z0-9_-]{80,}/),
      `VAPID public key: ${JSON.stringify(config)}`,
    );
    const p256dh = Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');
    const device = await owner.ok('POST', '/v1/notifications/devices', {
      json: {
        endpoint: `https://push.example.test/send/${randomUUID()}`,
        keys: { p256dh, auth: randomBytes(16).toString('base64url') },
        app: 'web',
        label: 'CI',
      },
    });
    assert(device.id, 'device stored');
    const list = await owner.ok('GET', '/v1/notifications/devices');
    assert(JSON.stringify(list).includes(device.id), 'the device is listed');
  });

  await check(
    'an upload is scanned by ClamAV: the EICAR test file is quarantined and never served',
    async () => {
      const eicar = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
      const objectId = await upload(owner, orgId, eicar, 'image/jpeg');
      const r = await scanned(owner, orgId, objectId);
      assert(r.data?.error?.code === 'file_rejected', `EICAR must be refused (HTTP ${r.status})`);
      assert(r.data.error.details?.status === 'quarantined', `rejected as ${r.data.error.details?.status}`);
    },
  );

  await check('a clean upload passes the scan and is served byte for byte', async () => {
    const pdf = cleanPdf();
    const objectId = await upload(owner, orgId, pdf, 'application/pdf');
    const r = await scanned(owner, orgId, objectId);
    assert(r.status === 200 && r.data?.status === 'available', `HTTP ${r.status} ${JSON.stringify(r.data)}`);
    await assertServed(owner, r.data.url, pdf);
    // Kept for the restored phase: the same file must come back from the restored bucket.
    writeFileSync(join(STATE, 'clean-object'), JSON.stringify({ orgId, objectId }));
  });
}

if (phase === 'restored') {
  await check(
    'after the restore the Founder signs in with the same password and two-step factor',
    async () => {
      const f = await signIn(
        env('FOUNDER_EMAIL'),
        env('FOUNDER_PASSWORD'),
        readFileSync(join(STATE, 'founder-totp'), 'utf8'),
      );
      const status = await f.ok('GET', '/v1/founder/face-engine');
      assert(status.errorCode === 'face_engine_model_missing', `status errorCode: ${status.errorCode}`);
    },
  );
  await check('after the restore the clean upload is served again, byte for byte', async () => {
    const { orgId, objectId } = JSON.parse(readFileSync(join(STATE, 'clean-object'), 'utf8'));
    const owner = await signIn('marina@aurora.local', ...demoOwner());
    const link = await owner.ok('POST', `/v1/files/${objectId}/link`, {
      json: { variant: 'original' },
      headers: { 'x-org-id': orgId },
    });
    await assertServed(owner, link.url, cleanPdf());
  });
}

if (failures) {
  console.log(`smoke ${phase}: ${failures} check(s) failed`);
  process.exit(1);
}
console.log(`smoke ${phase}: all checks passed`);
