import { inArray } from 'drizzle-orm';
import { notifications } from '@af/db';
import { L } from '../i18n/index';
import { defineNotificationCategory, notify } from '../platform/notifications';
import { bindNetworkNotifier, type NetworkNotificationCategory } from './notify';
import { enqueueOutbox } from './outbox';

/**
 * Build 4 notifications delivered by the platform's notifications (Build 2's hand-off "platform"):
 * inbox, realtime, Web Push and e-mail with each person's preferences and quiet hours, and the
 * deep link to the exact place.
 */
const CATEGORY_KEYS: Record<NetworkNotificationCategory, string> = {
  billing: 'network.billing',
  payments: 'network.payments',
  partners: 'network.partners',
  sales: 'network.sales',
  support: 'network.support',
  waitlist: 'network.waitlist',
};

defineNotificationCategory({
  key: CATEGORY_KEYS.billing,
  label: L('Assinatura e faturas', 'Subscription and invoices', 'Suscripción y facturas'),
  description: L('Faturas a vencer, pagamentos não aprovados, suspensão e fim do teste.', 'Invoices due, payments not approved, suspension and trial end.', 'Facturas por vencer, pagos no aprobados, suspensión y fin de la prueba.'),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  pushPrivacy: 'full',
});
defineNotificationCategory({
  key: CATEGORY_KEYS.payments,
  label: L('Recebimentos', 'Receivables', 'Cobros'),
  description: L('Pagamentos de pacientes, estornos, disputas e a conta de recebimento.', 'Patient payments, refunds, disputes and the receiving account.', 'Pagos de pacientes, reembolsos, disputas y la cuenta de cobro.'),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});
defineNotificationCategory({
  key: CATEGORY_KEYS.partners,
  label: L('Parceria e comissões', 'Partnership and commissions', 'Asociación y comisiones'),
  description: L('Novas comissões, repasses aprovados, pagos ou com falha.', 'New commissions, payouts approved, paid or failed.', 'Nuevas comisiones, pagos aprobados, pagados o fallidos.'),
  audience: 'platform',
  defaults: { inApp: true, push: true, email: true },
  pushPrivacy: 'full',
});
defineNotificationCategory({
  key: CATEGORY_KEYS.sales,
  label: L('Vendas e leads', 'Sales and leads', 'Ventas y leads'),
  description: L('Leads atribuídos, demos e prazos de atendimento.', 'Assigned leads, demos and service deadlines.', 'Leads asignados, demos y plazos de atención.'),
  audience: 'platform',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'full',
});
defineNotificationCategory({
  key: CATEGORY_KEYS.support,
  label: L('Suporte', 'Support', 'Soporte'),
  description: L('Respostas a chamados, novos chamados, escalonamentos e prazos.', 'Ticket replies, new tickets, escalations and deadlines.', 'Respuestas a solicitudes, nuevas solicitudes, escalamientos y plazos.'),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  pushPrivacy: 'generic',
});
defineNotificationCategory({
  key: CATEGORY_KEYS.waitlist,
  label: L('Lista de espera', 'Waitlist', 'Lista de espera'),
  description: L('Movimento da lista de espera do pré-lançamento.', 'Pre-launch waitlist activity.', 'Movimiento de la lista de espera del prelanzamiento.'),
  audience: 'platform',
  defaults: { inApp: true, push: false, email: false },
  pushPrivacy: 'full',
});

bindNetworkNotifier(async (tx, services, n) => {
  const input = {
    userIds: n.userIds,
    category: CATEGORY_KEYS[n.category],
    orgId: n.organizationId ?? null,
    title: n.title,
    body: n.body,
    link: n.link,
    data: { kind: n.kind },
    source: { type: `network.${n.kind}`, id: n.dedupeKey.slice(0, 200) },
  };
  // Inside an action: realtime and delivery run after the action's transaction commits.
  if (n.afterCommit) {
    await notify({ tx, services, afterCommit: n.afterCommit }, input);
    return;
  }
  // Outside an action (jobs, provider notifications): the outbox publishes them once committed.
  const ids = await notify({ tx, services, afterCommit: () => undefined }, input);
  if (!ids.length) return;
  const rows = await tx.select({ id: notifications.id, userId: notifications.userId }).from(notifications).where(inArray(notifications.id, ids));
  await enqueueOutbox(tx, services, rows);
});
