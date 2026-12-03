import type { Services } from '../../actions/types';
import { L } from '../../i18n/index';
import { defineNotificationCategory, notify, type NotifyContext } from '../../platform/notifications';
import { holders } from '../messaging/store';
import { MARKETING_PERMISSIONS as PERM } from './permissions';

/**
 * Notification categories of the marketing module. A campaign waiting for confirmation goes to
 * the people who may confirm it; a campaign that paused by itself (kill switch, limit, price or
 * channel change) or finished goes to whoever confirmed it and the unit's confirmers.
 */
export const CAMPAIGN_REVIEW = defineNotificationCategory({
  key: 'marketing.campaign_review',
  label: L('Campanhas aguardando confirmação', 'Campaigns waiting for confirmation', 'Campañas esperando confirmación'),
  description: L(
    'Quando alguém envia uma campanha para revisão e ela precisa da sua confirmação para sair.',
    'When someone submits a campaign for review and it needs your confirmation to go out.',
    'Cuando alguien envía una campaña a revisión y necesita su confirmación para salir.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'full',
});

export const CAMPAIGN_PAUSED = defineNotificationCategory({
  key: 'marketing.campaign_paused',
  label: L('Campanhas pausadas', 'Paused campaigns', 'Campañas pausadas'),
  description: L(
    'Quando uma campanha para sozinha: gastos pausados, limite atingido, preço alterado ou canal desconectado.',
    'When a campaign stops by itself: spending paused, limit reached, price changed or channel disconnected.',
    'Cuando una campaña se detiene sola: gastos pausados, límite alcanzado, precio cambiado o canal desconectado.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  pushPrivacy: 'full',
});

export const CAMPAIGN_COMPLETED = defineNotificationCategory({
  key: 'marketing.campaign_completed',
  label: L('Campanhas concluídas', 'Completed campaigns', 'Campañas concluidas'),
  description: L('Quando todas as mensagens de uma campanha foram enviadas.', 'When every message of a campaign has been sent.', 'Cuando todos los mensajes de una campaña fueron enviados.'),
  audience: 'staff',
  defaults: { inApp: true, push: false, email: false },
  pushPrivacy: 'full',
});

export interface CampaignRef {
  readonly id: string;
  readonly organizationId: string;
  readonly clinicId: string;
  readonly name: string;
  readonly confirmedBy?: string | null;
  readonly submittedBy?: string | null;
}

type Ctx = NotifyContext & { readonly services: Services };

export const campaignLink = (id: string) => `/marketing/campanhas/${id}`;

export async function notifyReviewers(ctx: Ctx, c: CampaignRef, actorId: string, at: Date): Promise<void> {
  const people = (await holders(ctx.services, PERM.CAMPAIGN_SEND, c.organizationId, c.clinicId)).filter((u) => u !== actorId);
  await notify(ctx, {
    userIds: people,
    category: CAMPAIGN_REVIEW.key,
    orgId: c.organizationId,
    clinicId: c.clinicId,
    title: L('Campanha para confirmar: {name}', 'Campaign to confirm: {name}', 'Campaña para confirmar: {name}'),
    body: L('Revise o público, a mensagem e o custo antes de enviar.', 'Review the audience, the message and the cost before sending.', 'Revise el público, el mensaje y el costo antes de enviar.'),
    params: { name: c.name },
    link: `${campaignLink(c.id)}/revisar`,
    source: { type: `marketing_campaign_review_${at.getTime()}`, id: c.id },
  });
}

const PAUSE_TEXT = {
  spend_paused: L('Os gastos foram pausados pelo Founder.', 'Spending was paused by the Founder.', 'El Founder pausó los gastos.'),
  spend_limit_reached: L('Um limite de gastos foi atingido.', 'A spending limit was reached.', 'Se alcanzó un límite de gastos.'),
  price_changed: L('O preço por mensagem mudou; confirme o novo custo para continuar.', 'The price per message changed; confirm the new cost to continue.', 'El precio por mensaje cambió; confirme el nuevo costo para continuar.'),
  channel_not_connected: L('O canal de envio foi desconectado.', 'The sending channel was disconnected.', 'El canal de envío se desconectó.'),
  template_unavailable: L('O modelo aprovado do WhatsApp deixou de estar disponível.', 'The approved WhatsApp template is no longer available.', 'La plantilla aprobada de WhatsApp dejó de estar disponible.'),
} as const;
export type PauseReason = keyof typeof PAUSE_TEXT;
export const PAUSE_REASONS = Object.keys(PAUSE_TEXT) as PauseReason[];

export async function notifyPaused(ctx: Ctx, c: CampaignRef, reason: PauseReason, at: Date): Promise<void> {
  const people = await holders(ctx.services, PERM.CAMPAIGN_SEND, c.organizationId, c.clinicId);
  await notify(ctx, {
    userIds: [...new Set([...(c.confirmedBy ? [c.confirmedBy] : []), ...people])],
    category: CAMPAIGN_PAUSED.key,
    orgId: c.organizationId,
    clinicId: c.clinicId,
    title: L('Campanha pausada: {name}', 'Campaign paused: {name}', 'Campaña pausada: {name}'),
    body: PAUSE_TEXT[reason],
    params: { name: c.name },
    link: campaignLink(c.id),
    priority: 'high',
    source: { type: `marketing_campaign_paused_${at.getTime()}`, id: c.id },
  });
}

export async function notifyCompleted(ctx: Ctx, c: CampaignRef): Promise<void> {
  await notify(ctx, {
    userIds: [...new Set([c.confirmedBy, c.submittedBy].filter((x): x is string => !!x))],
    category: CAMPAIGN_COMPLETED.key,
    orgId: c.organizationId,
    clinicId: c.clinicId,
    title: L('Campanha concluída: {name}', 'Campaign completed: {name}', 'Campaña concluida: {name}'),
    body: L('Veja entregas, respostas e agendamentos.', 'See deliveries, replies and bookings.', 'Vea entregas, respuestas y citas.'),
    params: { name: c.name },
    link: campaignLink(c.id),
    source: { type: 'marketing_campaign_completed', id: c.id },
  });
}
