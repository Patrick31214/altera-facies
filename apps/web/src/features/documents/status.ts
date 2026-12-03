import type { PillTone } from '@af/ui';
import type { MessageKey } from '@/i18n';
import type { BlockKind, DocumentSummary, SigningDone, SigningReading, SigningView } from './types';

/**
 * Pure logic of the documents screens (kept apart from the components so it is unit tested):
 * what a document's status reads as, where the patient is in the signing page, and how the
 * template editor turns blocks into form rows and back.
 */

type StatusInput = Pick<
  DocumentSummary,
  | 'archived'
  | 'status'
  | 'requiresPatientSignature'
  | 'requiresProfessionalSignature'
  | 'patientSignedAt'
  | 'pendingRequest'
  | 'lastRequestStatus'
>;

/** One label and tone that says what the document is waiting for. */
export function documentStatus(d: StatusInput): { label: MessageKey; tone: PillTone } {
  if (d.archived) return { label: 'documents.status.archived', tone: 'line' };
  if (d.status === 'signed') return { label: 'documents.status.signed', tone: 'ok' };
  const patientDone = !d.requiresPatientSignature || !!d.patientSignedAt;
  if (patientDone)
    return d.requiresProfessionalSignature
      ? { label: 'documents.status.awaitingProfessional', tone: 'warn' }
      : { label: 'documents.status.issued', tone: 'neutral' };
  if (d.pendingRequest) return { label: 'documents.status.awaitingPatient', tone: 'warn' };
  if (d.lastRequestStatus === 'locked') return { label: 'documents.status.locked', tone: 'err' };
  if (d.lastRequestStatus === 'expired') return { label: 'documents.status.linkExpired', tone: 'warn' };
  return { label: 'documents.status.toSend', tone: 'neutral' };
}

export function requestTone(status: 'pending' | 'signed' | 'cancelled' | 'expired' | 'locked'): PillTone {
  switch (status) {
    case 'signed':
      return 'ok';
    case 'pending':
      return 'warn';
    case 'locked':
      return 'err';
    default:
      return 'line';
  }
}

// ── The patient's signing page ─────────────────────────────────────────────────────────

export type SigningStep = 'closed' | 'unavailable' | 'channel' | 'code' | 'read' | 'done';

/** Where the patient is: the server's view, the reading unlocked by the code, the signed result. */
export function signingStep(
  view: SigningView,
  reading: SigningReading | null,
  done: SigningDone | null,
  now: number,
): SigningStep {
  if (done) return 'done';
  if (view.status !== 'pending') return 'closed';
  if (!view.sealAvailable) return 'unavailable';
  if (reading && Date.parse(reading.accessExpiresAt) > now) return 'read';
  if (view.code && Date.parse(view.code.expiresAt) > now && view.code.attemptsLeft > 0) return 'code';
  return 'channel';
}

/** Seconds until an instant (0 once it has passed). */
export const secondsUntil = (iso: string, now: number) =>
  Math.max(0, Math.ceil((Date.parse(iso) - now) / 1000));

/** The message for a failed step of the signing page. */
export function signingError(
  code: string,
  details: Record<string, unknown>,
): { key: MessageKey; params?: Record<string, string | number> } {
  const reason = typeof details.reason === 'string' ? details.reason : null;
  switch (code) {
    case 'otp_invalid':
      if (reason === 'wrong_code')
        return { key: 'signing.wrongCode', params: { n: Number(details.attemptsLeft ?? 0) } };
      if (reason === 'code_expired') return { key: 'signing.codeExpired' };
      if (reason === 'access_expired' || reason === 'access_invalid') return { key: 'signing.accessExpired' };
      return { key: 'signing.noCode' };
    case 'rate_limited':
      return reason === 'too_many_codes' ? { key: 'signing.tooManyCodes' } : { key: 'signing.wait' };
    case 'channel_not_connected':
      return { key: 'signing.whatsappDown' };
    case 'link_expired':
      return { key: 'signing.closed.expired' };
    case 'link_revoked':
      return reason === 'locked' ? { key: 'signing.closed.locked' } : { key: 'signing.closed.cancelled' };
    case 'signature_not_configured':
      return { key: 'signing.unavailable' };
    case 'not_found':
      return { key: 'signing.notFound' };
    default:
      return { key: 'signing.error' };
  }
}

// ── Template editor ───────────────────────────────────────────────────────────────────

export interface EditableBlock {
  readonly key: string;
  readonly kind: BlockKind;
  /** The text, or for a list one item per line. */
  readonly text: string;
}

export interface ApiBlock {
  readonly kind: BlockKind;
  readonly text?: string;
  readonly items?: string[];
}

let counter = 0;
const nextKey = () => `b${++counter}`;

export function toEditable(blocks: readonly ApiBlock[]): EditableBlock[] {
  return blocks.map((b) => ({
    key: nextKey(),
    kind: b.kind,
    text: b.kind === 'bullets' ? (b.items ?? []).join('\n') : (b.text ?? ''),
  }));
}

export const emptyBlock = (kind: BlockKind = 'paragraph'): EditableBlock => ({
  key: nextKey(),
  kind,
  text: '',
});

/** The blocks as the API takes them; empty rows and empty list lines are dropped. */
export function toApiBlocks(blocks: readonly EditableBlock[]): ApiBlock[] {
  const out: ApiBlock[] = [];
  for (const b of blocks) {
    if (b.kind === 'bullets') {
      const items = b.text
        .split('\n')
        .map((l) => l.replace(/^\s*[-•*]\s*/, '').trim())
        .filter(Boolean);
      if (items.length) out.push({ kind: 'bullets', items });
    } else if (b.text.trim()) out.push({ kind: b.kind, text: b.text.trim() });
  }
  return out;
}

export function moveBlock<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (to < 0 || to >= list.length) return [...list];
  const copy = [...list];
  const [item] = copy.splice(index, 1);
  copy.splice(to, 0, item!);
  return copy;
}

const VARIABLE = /\{\{\s*([a-z_.]+)\s*\}\}/g;

/** The variables a text uses that the platform does not know. */
export function unknownVariables(texts: readonly string[], known: readonly string[]): string[] {
  const set = new Set(known);
  const out = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(VARIABLE)) if (!set.has(m[1]!)) out.add(m[1]!);
  return [...out];
}

/** The texts of a template (title and every block), for checks like unknownVariables. */
export const templateTexts = (title: string, blocks: readonly EditableBlock[]) => [
  title,
  ...blocks.map((b) => b.text),
];

/** A safe file name for a download. */
export function downloadName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120) || 'documento.pdf';
}
