import { auditEvents, newId, type AuditActorType, type AuditOutcome, type DbOrTx } from '@af/db';

export interface AuditEventInput {
  readonly action: string;
  readonly outcome: AuditOutcome;
  readonly actorType: AuditActorType;
  readonly actorUserId?: string | null;
  readonly organizationId?: string | null;
  readonly clinicId?: string | null;
  readonly targetType?: string | null;
  readonly targetId?: string | null;
  readonly reason?: string | null;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly metadata?: Record<string, unknown> | null;
  readonly ip?: string | null;
  readonly userAgent?: string | null;
  readonly requestId?: string | null;
  readonly sessionId?: string | null;
  readonly aiProposalId?: string | null;
}

const SECRET_KEY = /(password|secret|token|hash|ciphertext|bidx|recovery|wrapped|otp|code_hash|codehash|publickey|public_key)/i;

/**
 * Removes secrets from before/after snapshots: anything whose key looks like a secret,
 * every Buffer, and encrypted values. Identifiers stay encrypted at rest in the audit log too.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (depth > 8) return '[depth]';
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return '[binary]';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? (v === null || v === undefined ? null : '[redacted]') : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.startsWith('v1.') && value.split('.').length === 4) return '[encrypted]';
  if (typeof value === 'bigint') return value.toString();
  return value;
}

/** Only the fields that changed (keeps the audit log compact and readable). */
export function diff(before: unknown, after: unknown): { before: unknown; after: unknown } {
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') {
    return { before: redact(before), after: redact(after) };
  }
  const b = redact(before) as Record<string, unknown>;
  const a = redact(after) as Record<string, unknown>;
  const ob: Record<string, unknown> = {};
  const oa: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (key === 'updatedAt' || key === 'updatedBy') continue;
    if (JSON.stringify(b[key]) !== JSON.stringify(a[key])) {
      ob[key] = b[key];
      oa[key] = a[key];
    }
  }
  return { before: ob, after: oa };
}

/** Appends one event to the audit log (inside the caller's transaction when given one). */
export async function writeAudit(db: DbOrTx, event: AuditEventInput): Promise<string> {
  const id = newId();
  await db.insert(auditEvents).values({
    id,
    action: event.action,
    outcome: event.outcome,
    actorType: event.actorType,
    actorUserId: event.actorUserId ?? null,
    organizationId: event.organizationId ?? null,
    clinicId: event.clinicId ?? null,
    targetType: event.targetType ?? null,
    targetId: event.targetId ?? null,
    reason: event.reason ?? null,
    before: event.before === undefined ? null : redact(event.before),
    after: event.after === undefined ? null : redact(event.after),
    metadata: event.metadata ? redact(event.metadata) : null,
    ip: event.ip ?? null,
    userAgent: event.userAgent ? event.userAgent.slice(0, 512) : null,
    requestId: event.requestId ?? null,
    sessionId: event.sessionId ?? null,
    aiProposalId: event.aiProposalId ?? null,
  });
  return id;
}
