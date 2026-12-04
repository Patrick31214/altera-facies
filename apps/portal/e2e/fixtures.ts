import { closeSync, existsSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, request, test as base, type APIRequestContext, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

/**
 * Helpers of the portal's end-to-end tests. The clinic side (staff inviting a patient) goes
 * straight to the API; the patient side goes through the portal's real screens. E-mails come
 * from the mail outbox the API and worker write to (MAIL_TRANSPORT=file).
 */
export const API_URL = process.env.PLAYWRIGHT_API_URL ?? 'http://127.0.0.1:4000';
export const MAIL_DIR = process.env.MAIL_OUTBOX_DIR ?? fileURLToPath(new URL('../../../.tmp/mail/', import.meta.url));

/** Development seed accounts (apps/api/scripts/seed.ts). */
export const DEV = {
  password: process.env.SEED_PASSWORD ?? 'altera-dev-password-2026',
  totpSecret: process.env.SEED_TOTP_SECRET ?? 'KVKFKRCPNZQUYMLXOVYDSQKJKZDTSRLD',
  owner: 'marina@aurora.local',
};

/** A unique suffix so tests can run repeatedly against the same database. */
export const unique = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

/**
 * A TOTP code for a time step not used before by this account (codes are single-use per step).
 * The lock files are shared with the web app's suite, so both can run against one stack.
 */
async function freshTotp(secret: string, account: string): Promise<string> {
  for (;;) {
    const step = Math.floor(Date.now() / 30_000);
    try {
      closeSync(openSync(join(tmpdir(), `af-totp-${account.replace(/[^a-z0-9]/gi, '_')}-${step}`), 'wx'));
      return new TOTP({ secret: Secret.fromBase32(secret) }).generate({ timestamp: step * 30_000 + 1_000 });
    } catch {
      await new Promise((r) => setTimeout(r, (step + 1) * 30_000 - Date.now() + 200));
    }
  }
}

interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly kind: string;
}

/** The newest e-mail of a kind to an address, written after `after` (ms). */
export async function waitForMail(to: string, kind: string, after: number): Promise<Mail> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (existsSync(MAIL_DIR)) {
      const names = readdirSync(MAIL_DIR)
        .filter((n) => n.endsWith('.json') && Number.parseInt(n, 10) >= after - 1_000)
        .sort()
        .reverse();
      for (const name of names) {
        const mail = JSON.parse(readFileSync(join(MAIL_DIR, name), 'utf8')) as Mail;
        if (mail.kind === kind && mail.to.toLowerCase() === to.toLowerCase()) return mail;
      }
    }
    if (Date.now() > deadline) throw new Error(`no ${kind} e-mail for ${to} in ${MAIL_DIR}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** The six-digit sign-in code of the newest code e-mail to `to`. */
export async function codeFor(to: string, after: number): Promise<string> {
  const mail = await waitForMail(to, 'security_notice', after);
  const code = /\b(\d{6})\b/.exec(mail.text)?.[1];
  expect(code, 'a six-digit code in the e-mail').toBeTruthy();
  return code!;
}

export interface Staff {
  readonly api: APIRequestContext;
  readonly orgId: string;
  readonly clinicId: string;
  post(path: string, data: unknown): Promise<unknown>;
  dispose(): Promise<void>;
}

/** The clinic owner of the seed, signed in to the API (password + TOTP), working in Aurora Centro. */
export async function staffSession(): Promise<Staff> {
  const api = await request.newContext({ baseURL: API_URL });
  const signIn = await api.post('/v1/auth/sign-in', { data: { email: DEV.owner, password: DEV.password, client: 'web' } });
  expect(signIn.ok(), await signIn.text()).toBeTruthy();
  // Every state-changing call after the sign-in carries the CSRF token of its cookie.
  const csrf = async () => {
    const { cookies } = await api.storageState();
    return decodeURIComponent(cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '');
  };
  const mfa = await api.post('/v1/auth/mfa/verify', {
    headers: { 'x-csrf-token': await csrf() },
    data: { method: 'totp', code: await freshTotp(DEV.totpSecret, DEV.owner) },
  });
  expect(mfa.ok(), await mfa.text()).toBeTruthy();
  const session = (await (await api.get('/v1/auth/session')).json()) as { memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[] };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinicId = m.clinics.find((c) => c.name === 'Aurora Centro')!.id;
  const headers = async () => ({ 'x-csrf-token': await csrf(), 'x-org-id': m.organizationId, 'x-clinic-id': clinicId });
  return {
    api,
    orgId: m.organizationId,
    clinicId,
    async post(path, data) {
      const res = await api.post(`/v1${path}`, { headers: await headers(), data });
      expect(res.ok(), `${path}: ${await res.text()}`).toBeTruthy();
      return (await res.json()) as unknown;
    },
    dispose: () => api.dispose(),
  };
}

/**
 * A new patient of Aurora Centro with an e-mail, invited to the portal by the clinic.
 * Returns the address and the invitation link's path (/convite/<token>).
 */
export async function invitedPatient(staff: Staff, firstName: string): Promise<{ email: string; invitePath: string; patientId: string }> {
  const email = `paciente-${unique()}@example.com`;
  const patient = (await staff.post('/patients', {
    fullName: `${firstName} Teste`,
    primaryClinicId: staff.clinicId,
    contacts: [{ kind: 'email', value: email, isPrimary: true }],
  })) as { id: string; contacts: { id: string; kind: string }[] };
  const contact = patient.contacts.find((c) => c.kind === 'email')!;
  const sent = Date.now();
  await staff.post(`/patients/${patient.id}/portal/invite`, { contactId: contact.id });
  const mail = await waitForMail(email, 'invitation', sent);
  const invitePath = /\/convite\/[\w-]+/.exec(mail.text)?.[0];
  expect(invitePath, 'an invitation link in the e-mail').toBeTruthy();
  return { email, invitePath: invitePath!, patientId: patient.id };
}

/** Accepts the invitation through the portal's screens and lands on the home. */
export async function acceptInvitation(page: Page, invitePath: string, email: string): Promise<void> {
  await page.goto(invitePath);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('convidou você');
  const asked = Date.now();
  await page.getByRole('button', { name: 'Enviar código' }).click();
  await page.getByLabel('Código de 6 dígitos').fill(await codeFor(email, asked));
  await page.waitForURL((url) => url.pathname === '/');
}

/** Signs in on /entrar with a code sent by e-mail. */
export async function signInByEmail(page: Page, email: string): Promise<void> {
  await page.goto('/entrar');
  // WhatsApp is offered first when the platform number is connected.
  const emailTab = page.getByRole('radio', { name: 'E-mail' });
  if (await emailTab.isVisible()) await emailTab.click();
  await page.getByLabel('E-mail', { exact: true }).fill(email);
  let asked = Date.now();
  await page.getByRole('button', { name: 'Receber código' }).click();
  // A new code for the same contact waits out a short cooldown: the page says how long, and the
  // person asks again after it (as a patient who just received a code would).
  const codeField = page.getByLabel('Código de 6 dígitos');
  const wait = page.getByText(/Aguarde (\d+) segundos/);
  if (await Promise.race([codeField.waitFor().then(() => false), wait.waitFor().then(() => true)])) {
    const seconds = Number(/Aguarde (\d+) segundos/.exec((await wait.textContent()) ?? '')?.[1] ?? 30);
    await page.waitForTimeout((seconds + 1) * 1000);
    asked = Date.now();
    await page.getByRole('button', { name: 'Receber código' }).click();
  }
  await codeField.fill(await codeFor(email, asked));
  await page.waitForURL((url) => url.pathname === '/');
}

export { base as test, expect };
