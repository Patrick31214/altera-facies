import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { lgpdRequests, withContext } from '@af/db';
import { auditDetached } from '../../actions/executor';
import type { Services } from '../../actions/types';
import { L } from '../../i18n/index';
import { purgeExpiredExports, requeueStalledExports } from './export';
import { LGPD_POLICY, escalationStep } from './policy';
import { KIND_TEXT, LGPD_DEADLINE_CATEGORY, deciders, notifyStaff } from './store';

/**
 * Nobody is left unanswered (law 10): requests close to their legal deadline remind the assignee
 * (or the unit's decision holders when nobody is assigned); overdue requests go to every decision
 * holder of the organization and keep coming back, urgent, until they are answered.
 */
export async function escalateDeadlines(services: Services): Promise<number> {
  const now = services.now();
  const horizon = new Date(now.getTime() + LGPD_POLICY.dueSoonMs);
  const candidates = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: lgpdRequests.id })
      .from(lgpdRequests)
      .where(and(inArray(lgpdRequests.status, ['open', 'in_review']), isNull(lgpdRequests.deletedAt), sql`${lgpdRequests.dueAt} <= ${horizon}`))
      .orderBy(lgpdRequests.dueAt)
      .limit(500),
  );
  let sent = 0;
  for (const { id } of candidates) {
    const after: (() => Promise<void>)[] = [];
    const done = await withContext(services.db, { scope: 'system' }, async (tx) => {
      const [r] = await tx.select().from(lgpdRequests).where(eq(lgpdRequests.id, id)).for('update', { skipLocked: true });
      if (!r) return null;
      const step = escalationStep(r, now);
      if (!step) return null;
      const unit = await deciders(services, r.organizationId, r.clinicId);
      const recipients = step.audience === 'assignee' ? (r.assignedTo ? [r.assignedTo] : unit) : [...new Set([...(r.assignedTo ? [r.assignedTo] : []), ...unit, ...(await deciders(services, r.organizationId, null, true))])];
      const c = { tx, services, afterCommit: (fn: () => Promise<void>) => after.push(fn) };
      await notifyStaff(c, r, recipients, {
        category: LGPD_DEADLINE_CATEGORY.key,
        title: step.level === 1 ? L('Prazo de pedido LGPD termina em breve ({kind})', 'LGPD request deadline is close ({kind})', 'El plazo de una solicitud LGPD termina pronto ({kind})') : L('Pedido LGPD atrasado ({kind})', 'Overdue LGPD request ({kind})', 'Solicitud LGPD atrasada ({kind})'),
        body: L('O paciente tem direito a resposta no prazo legal. Abra o pedido para atender ou responder.', 'The patient is entitled to an answer within the legal deadline. Open the request to fulfil or answer it.', 'El paciente tiene derecho a una respuesta en el plazo legal. Abre la solicitud para atenderla o responderla.'),
        params: { kind: KIND_TEXT[r.kind]['pt-BR'] },
        priority: step.urgent ? 'urgent' : step.level >= 2 ? 'high' : 'normal',
        source: `lgpd_request_escalation:${step.level}`,
      });
      await tx.update(lgpdRequests).set({ escalationLevel: step.level, lastEscalatedAt: now }).where(eq(lgpdRequests.id, r.id));
      return { r, step, recipients };
    });
    for (const fn of after) await fn().catch(() => undefined);
    if (done) {
      sent++;
      await auditDetached(services, { action: 'lgpd.requests.escalate', outcome: 'success', actorType: 'system', organizationId: done.r.organizationId, clinicId: done.r.clinicId, targetType: 'lgpd_request', targetId: done.r.id, metadata: { level: done.step.level, recipients: done.recipients.length } });
    }
  }
  return sent;
}

/** The hourly LGPD maintenance: deadline escalation, export file purge, stalled export retry. */
export async function lgpdMaintenance(services: Services): Promise<{ escalated: number; purged: number; requeued: number }> {
  const escalated = await escalateDeadlines(services);
  const purged = await purgeExpiredExports(services);
  const requeued = await requeueStalledExports(services);
  return { escalated, purged, requeued };
}
