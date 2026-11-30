/** Audit filters as they live in the URL (shared by the server loader and the client view). */
export interface AuditFilters {
  action: string;
  actorUserId: string;
  targetType: string;
  targetId: string;
  outcome: '' | 'success' | 'denied' | 'failure';
  organizationId: string;
}

const PARAM: Record<keyof AuditFilters, string> = {
  action: 'action',
  actorUserId: 'ator',
  targetType: 'alvo',
  targetId: 'alvoId',
  outcome: 'resultado',
  organizationId: 'org',
};

export function auditHref(f: Partial<AuditFilters>, eventId?: string): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) q.set(PARAM[k as keyof AuditFilters], v);
  if (eventId) q.set('evento', eventId);
  const s = q.toString();
  return `/founder/auditoria${s ? `?${s}` : ''}${eventId ? `#evento-${eventId}` : ''}`;
}

export function auditQuery(f: AuditFilters) {
  return {
    ...(f.action ? { action: f.action } : {}),
    ...(f.actorUserId ? { actorUserId: f.actorUserId } : {}),
    ...(f.targetType ? { targetType: f.targetType } : {}),
    ...(f.targetId ? { targetId: f.targetId } : {}),
    ...(f.outcome ? { outcome: f.outcome } : {}),
    ...(f.organizationId ? { organizationId: f.organizationId } : {}),
  };
}
