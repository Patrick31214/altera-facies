import { L } from '../i18n/index';
import { defineNotificationCategory } from '../platform/notifications';

/**
 * Spending made visible (law 15): when a spend limit crosses its alert threshold the Founder is told
 * through the platform's notifications (in-app always, push and e-mail by default), once per limit
 * and period, with a link to the spending console.
 */
export const SPEND_ALERT_CATEGORY = defineNotificationCategory({
  key: 'founder.spend_alert',
  label: L('Alertas de gastos', 'Spending alerts', 'Alertas de gastos'),
  description: L(
    'Quando um limite de gastos de IA, mensagens ou 3D atinge o percentual de alerta.',
    'When an AI, messaging or 3D spending limit reaches its alert percentage.',
    'Cuando un límite de gastos de IA, mensajes o 3D alcanza su porcentaje de alerta.',
  ),
  audience: 'platform',
  defaults: { inApp: true, push: true, email: true },
  required: true,
  urgent: true,
  pushPrivacy: 'full',
});

export const SPEND_ALERT_TEXT = {
  title: L('Gastos em {pct}% do limite', 'Spending at {pct}% of the limit', 'Gastos al {pct}% del límite'),
  body: L('{scope} · {meter} · {period}: {used} de {limit}.', '{scope} · {meter} · {period}: {used} of {limit}.', '{scope} · {meter} · {period}: {used} de {limit}.'),
} as const;
