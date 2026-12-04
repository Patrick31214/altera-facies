import { newId } from '@af/db';
import { expect } from 'vitest';
import { PORTAL_POLICY, executeAction, registry, resolvePortalSession, type Effects, type PatientPrincipal } from '../src/index';
import type { ClinicFixture } from './clinic-fixture';
import { call, request, type Harness, type Session } from './harness';

/** Build 2 · patient portal tests: calls actions as the portal transport would, as a patient. */
export interface PortalClient {
  /** The session cookie's token (replaced when the session rotates). */
  token: string;
  readonly deviceUuid: string;
  readonly ip: string;
  readonly userAgent: string;
}

export const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

let ipSeq = 0;
/** A fresh client address (rate limits are per IP). */
export const freshIp = () => `10.200.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

/**
 * Runs an action without a staff actor. Patient actions resolve the principal from `token`
 * (exactly like the cookie), so revoked or expired sessions fail as they would over HTTP.
 */
export async function portalCall<T = Record<string, unknown>>(
  h: Harness,
  id: string,
  input: unknown,
  opts: { token?: string | null; ip?: string; deviceUuid?: string | null; userAgent?: string | null; principal?: PatientPrincipal | null } = {},
): Promise<T & { __effects: Effects }> {
  const action = registry.get(id);
  if (!action) throw new Error(`unknown action ${id}`);
  const patient = opts.principal !== undefined ? opts.principal : opts.token ? await resolvePortalSession(h.services, opts.token) : null;
  const res = await executeAction(action, input, {
    services: h.services,
    actor: null,
    tenant: { orgId: null, clinicId: null },
    request: { requestId: newId(), ip: opts.ip ?? request().ip, userAgent: opts.userAgent === undefined ? IPHONE : opts.userAgent, deviceUuid: opts.deviceUuid ?? null },
    locale: 'pt-BR',
    rawBody: null,
    patient,
  });
  return Object.assign(res.output as object, { __effects: res.effects }) as T & { __effects: Effects };
}

/** Calls a patient action as this client and follows a rotated cookie. */
export async function asPatient<T = Record<string, unknown>>(h: Harness, client: PortalClient, id: string, input: unknown = {}): Promise<T & { __effects: Effects }> {
  const out = await portalCall<T>(h, id, input, { token: client.token, ip: client.ip, deviceUuid: client.deviceUuid, userAgent: client.userAgent });
  const s = out.__effects.portalSession;
  if (s && s !== 'clear') client.token = s.token;
  return out;
}

/** The six-digit code of the last sign-in e-mail sent to `to`. */
export function lastEmailCode(h: Harness, to: string): string {
  const mail = h.mailer.sent.filter((m) => m.kind === 'security_notice' && m.to === to).at(-1);
  expect(mail, `no code e-mail to ${to}`).toBeDefined();
  return /\b(\d{6})\b/.exec(mail!.text)![1]!;
}

/** The token of the last portal invitation e-mailed to `to`. */
export function lastInviteToken(h: Harness, to: string): string {
  const mail = h.mailer.sent.filter((m) => m.kind === 'invitation' && m.to === to).at(-1);
  expect(mail, `no invitation to ${to}`).toBeDefined();
  return /\/convite\/([\w-]+)/.exec(mail!.text)![1]!;
}

export interface PortalPatient {
  readonly patientId: string;
  readonly email: string;
  readonly emailContactId: string;
  readonly phoneContactId: string | null;
}

/** A patient with an e-mail (and optionally a WhatsApp phone). */
export async function portalPatient(
  h: Harness,
  c: ClinicFixture,
  opts: { name: string; email: string; phone?: string; responsibleProfessionalId?: string; by?: Session },
): Promise<PortalPatient> {
  const contacts: Record<string, unknown>[] = [{ kind: 'email', value: opts.email, isPrimary: !opts.phone }];
  if (opts.phone) contacts.unshift({ kind: 'phone', value: opts.phone, isPrimary: true, whatsapp: true });
  const p = await call<{ id: string }>(
    h,
    'patients.create',
    { fullName: opts.name, contacts, ...(opts.responsibleProfessionalId ? { responsibleProfessionalId: opts.responsibleProfessionalId } : {}) },
    { session: opts.by ?? c.owner, tenant: c.tenant },
  );
  const access = await call<{ contacts: { id: string; kind: string }[] }>(h, 'portal.access.get', { patientId: p.id }, { session: c.owner, tenant: c.tenant });
  return {
    patientId: p.id,
    email: opts.email,
    emailContactId: access.contacts.find((x) => x.kind === 'email')!.id,
    phoneContactId: access.contacts.find((x) => x.kind === 'phone')?.id ?? null,
  };
}

/** Invites the patient by e-mail and accepts with the e-mailed code: a signed-in portal client. */
export async function invitedAndSignedIn(h: Harness, c: ClinicFixture, p: PortalPatient, by?: Session): Promise<PortalClient & { accountId: string }> {
  await call(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: by ?? c.owner, tenant: c.tenant });
  const token = lastInviteToken(h, p.email);
  const ip = freshIp();
  const deviceUuid = crypto.randomUUID();
  const challenge = await portalCall<{ challengeId: string }>(h, 'portal.invitation.request_code', { token }, { ip, deviceUuid });
  const done = await portalCall<{ accountId: string }>(h, 'portal.sign_in.verify_code', { challengeId: challenge.challengeId, code: lastEmailCode(h, p.email) }, { ip, deviceUuid });
  const s = done.__effects.portalSession;
  if (!s || s === 'clear') throw new Error('no portal session');
  return { token: s.token, deviceUuid, ip, userAgent: IPHONE, accountId: done.accountId };
}

/** Signs in again with a code to the e-mail (a second device). */
export async function signInByEmail(h: Harness, email: string, opts: { ip?: string; userAgent?: string } = {}): Promise<PortalClient> {
  // Past the resend pause and spread under the per-contact limit.
  h.advance(PORTAL_POLICY.rate.perContact[0].windowMs / PORTAL_POLICY.rate.perContact[0].max + 1_000);
  const ip = opts.ip ?? freshIp();
  const deviceUuid = crypto.randomUUID();
  const userAgent = opts.userAgent ?? IPHONE;
  const challenge = await portalCall<{ challengeId: string }>(h, 'portal.sign_in.request_code', { kind: 'email', value: email }, { ip, deviceUuid, userAgent });
  const done = await portalCall(h, 'portal.sign_in.verify_code', { challengeId: challenge.challengeId, code: lastEmailCode(h, email) }, { ip, deviceUuid, userAgent });
  const s = done.__effects.portalSession;
  if (!s || s === 'clear') throw new Error('no portal session');
  return { token: s.token, deviceUuid, ip, userAgent };
}
