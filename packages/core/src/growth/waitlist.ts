import { randomBytes, randomInt } from 'node:crypto';
import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { consentRecords, newId, waitlistEntries, type Tx } from '@af/db';
import type { Services } from '../actions/types';
import { hmacSha256, sha256 } from '../crypto/primitives';
import { aadFor } from '../crypto/fields';
import { L, registerMessages, t, type Locale } from '../i18n/index';
import { bindWaitlistStats } from '../domain/founder-network-overview';

/** Waitlist helpers: tokens, referral codes, queue position, consent records, e-mails. */
registerMessages({
  'growth.mail.confirm.subject': L('Confirme sua vaga na lista de espera · {brand}', 'Confirm your place on the waitlist · {brand}', 'Confirme su lugar en la lista de espera · {brand}'),
  'growth.mail.confirm.body': L(
    'Olá {name},\n\nConfirme seu e-mail para entrar na lista de espera do {brand}:\n{link}\n\nDepois de confirmar, indique colegas e suba {bonus} posições por indicação confirmada.\n\nSe você não pediu isto, ignore esta mensagem; nenhum dado será usado. Para sair a qualquer momento: {unsubscribe}',
    'Hello {name},\n\nConfirm your e-mail to join the {brand} waitlist:\n{link}\n\nOnce confirmed, invite colleagues and move up {bonus} places for each confirmed referral.\n\nIf you did not ask for this, ignore this message; no data will be used. To leave at any time: {unsubscribe}',
    'Hola {name},\n\nConfirme su correo para unirse a la lista de espera de {brand}:\n{link}\n\nDespués de confirmar, invite a colegas y suba {bonus} posiciones por cada referido confirmado.\n\nSi no lo solicitó, ignore este mensaje; no se usará ningún dato. Para salir en cualquier momento: {unsubscribe}',
  ),
  'growth.mail.reminder.subject': L('Falta só confirmar sua vaga · {brand}', 'Just confirm your place · {brand}', 'Solo falta confirmar su lugar · {brand}'),
  'growth.mail.invite.subject': L('Sua vez chegou no {brand}', 'It’s your turn at {brand}', 'Llegó su turno en {brand}'),
  'growth.mail.invite.team': L('nossa equipe', 'our team', 'nuestro equipo'),
  'growth.mail.invite.body': L(
    'Olá {name},\n\nO {brand} abriu para você: {agent} vai entrar em contato nos próximos dias para ativar sua clínica.\n\nPara sair da lista: {unsubscribe}',
    'Hello {name},\n\n{brand} is open for you: {agent} will get in touch in the next few days to activate your clinic.\n\nTo leave the list: {unsubscribe}',
    'Hola {name},\n\n{brand} está abierto para usted: {agent} se pondrá en contacto en los próximos días para activar su clínica.\n\nPara salir de la lista: {unsubscribe}',
  ),
});

export const ACTIVE_STATUSES = ['confirmed', 'invited'] as const;

/** Unambiguous referral alphabet (no 0/O, 1/I). */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function referralCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

export function opaqueToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256(token) };
}

export const tokenHash = (token: string) => sha256(token);

/** IP hash for consent evidence (keyed: never reversible to an address without the secret). */
export function consentIpHash(services: Services, ip: string | null): Buffer | null {
  return ip ? hmacSha256(services.config.secretKey, `consent-ip:${ip}`) : null;
}

export function siteUrl(services: Services): string {
  return (services.config.siteUrl ?? process.env.PUBLIC_SITE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
}

export const localePath = (locale: string) => locale.toLowerCase();

export function referralUrl(services: Services, locale: string, code: string): string {
  return `${siteUrl(services)}/${localePath(locale)}?ref=${encodeURIComponent(code)}`;
}

export const aadWaitlist = (column: 'email' | 'name' | 'phone', id: string) => aadFor('waitlist_entries', column, id);

/** Position in line among active entries (1 = first). One index range count. */
export async function positionOf(tx: Tx, entry: { priorityScore: number; signupSeq: number }): Promise<{ position: number; total: number }> {
  const r = await tx.execute<{ ahead: number; total: number }>(sql`
    select
      count(*) filter (where (priority_score, signup_seq) < (${entry.priorityScore}::bigint, ${entry.signupSeq}::bigint))::int as ahead,
      count(*)::int as total
    from waitlist_entries
    where status in ('confirmed', 'invited') and deleted_at is null`);
  return { position: Number(r.rows[0]?.ahead ?? 0) + 1, total: Number(r.rows[0]?.total ?? 0) };
}

export async function activeTotal(tx: Tx, country?: string): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from waitlist_entries where status in ('confirmed', 'invited') and deleted_at is null
    ${country ? sql`and country_code = ${country}` : sql``}`);
  return Number(r.rows[0]?.n ?? 0);
}

/** Recomputes every active entry's score after the Founder changes the referral bonus. */
export async function rescoreAll(tx: Tx, bonus: number): Promise<void> {
  await tx.execute(sql`update waitlist_entries set priority_score = signup_seq - ${bonus}::bigint * referrals_count where deleted_at is null`);
}

export async function recordConsent(
  tx: Tx,
  input: { subjectId: string; subjectType?: 'waitlist_entry' | 'lead'; purpose: 'privacy' | 'marketing'; granted: boolean; version: string; locale: string; country: string; source: 'site' | 'email_link' | 'founder' | 'system'; ipHash: Buffer | null; basis?: 'consent' | 'contract' | 'legitimate_interest' },
): Promise<void> {
  await tx.insert(consentRecords).values({
    id: newId(),
    subjectType: input.subjectType ?? 'waitlist_entry',
    subjectId: input.subjectId,
    purpose: input.purpose,
    granted: input.granted,
    textVersion: input.version,
    locale: input.locale,
    countryCode: input.country,
    legalBasis: input.basis ?? 'consent',
    source: input.source,
    ipHash: input.ipHash,
  });
}

export function confirmationMail(services: Services, input: { locale: Locale; name: string; email: string; token: string; unsubscribeToken: string; bonus: number; reminder?: boolean }) {
  const base = `${siteUrl(services)}/${localePath(input.locale)}`;
  return {
    to: input.email,
    kind: 'waitlist' as const,
    subject: t(input.locale, (input.reminder ? 'growth.mail.reminder.subject' : 'growth.mail.confirm.subject') as never),
    text: t(input.locale, 'growth.mail.confirm.body' as never, {
      name: input.name,
      link: `${base}/confirmar?token=${encodeURIComponent(input.token)}`,
      bonus: input.bonus,
      unsubscribe: `${base}/descadastrar?token=${encodeURIComponent(input.unsubscribeToken)}`,
    }),
  };
}

/**
 * Erases the personal data of an entry (right to erasure / unconfirmed purge): the row stays,
 * soft-deleted, with only non-identifying fields (country, language, dates) for counts.
 */
export async function eraseEntry(tx: Tx, id: string, reason: string, now: Date): Promise<boolean> {
  const r = await tx
    .update(waitlistEntries)
    .set({
      emailCiphertext: null,
      emailBidx: null,
      nameCiphertext: null,
      phoneCiphertext: null,
      clinicName: null,
      profession: null,
      ipHash: null,
      confirmTokenHash: null,
      utm: {},
      status: 'erased',
      erasedAt: now,
      deletedAt: now,
      deletionReason: reason,
    })
    .where(and(eq(waitlistEntries.id, id), sql`${waitlistEntries.status} <> 'erased'`))
    .returning({ id: waitlistEntries.id });
  return r.length > 0;
}

/** Pending entries older than the purge window lose their personal data (never confirmed, never used). */
export async function purgeUnconfirmed(tx: Tx, olderThan: Date, now: Date, limit = 1000): Promise<number> {
  const rows = await tx
    .select({ id: waitlistEntries.id })
    .from(waitlistEntries)
    .where(and(eq(waitlistEntries.status, 'pending'), lt(waitlistEntries.createdAt, olderThan), isNull(waitlistEntries.deletedAt)))
    .limit(limit);
  for (const r of rows) await eraseEntry(tx, r.id, 'unconfirmed: personal data purged', now);
  return rows.length;
}

export const isActive = (status: string) => (ACTIVE_STATUSES as readonly string[]).includes(status);
export { inArray };

// ── Founder overview (screen 19): waitlist numbers, narrowed to one country when asked ──
bindWaitlistStats(async (tx, country) => {
  const r = await tx.execute<Record<string, number>>(sql`
    select
      count(*) filter (where status in ('confirmed', 'invited'))::int as confirmed,
      count(*) filter (where status = 'pending')::int as pending,
      count(*) filter (where created_at > now() - interval '7 days' and status not in ('unsubscribed', 'erased'))::int as joined7d,
      count(*) filter (where referred_by_id is not null and status not in ('unsubscribed', 'erased'))::int as referred,
      count(*) filter (where status = 'converted')::int as converted
    from waitlist_entries
    where deleted_at is null ${country ? sql`and country_code = ${country}` : sql``}`);
  const row = r.rows[0] ?? {};
  return { confirmed: Number(row.confirmed ?? 0), pending: Number(row.pending ?? 0), joined7d: Number(row.joined7d ?? 0), referred: Number(row.referred ?? 0), converted: Number(row.converted ?? 0) };
});
