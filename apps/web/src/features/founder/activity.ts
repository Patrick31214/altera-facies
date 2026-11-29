import type { MessageKey } from '@/i18n';

/** Readable names of the audited actions the console shows ("Agora", audit log). */
const ACTION_LABEL: Record<string, MessageKey> = {
  'platform.plan.create': 'founder.action.planCreate',
  'platform.plan.update': 'founder.action.planUpdate',
  'platform.plan.duplicate': 'founder.action.planDuplicate',
  'platform.plan.archive': 'founder.action.planArchive',
  'platform.plan.unarchive': 'founder.action.planUnarchive',
  'platform.plan.delete': 'founder.action.planDelete',
  'platform.plan.restore': 'founder.action.planRestore',
  'platform.promo_code.create': 'founder.action.promoCreate',
  'platform.promo_code.update': 'founder.action.promoUpdate',
  'platform.promo_code.delete': 'founder.action.promoDelete',
  'platform.promo_code.restore': 'founder.action.promoRestore',
  'platform.promo_link.create': 'founder.action.linkCreate',
  'platform.promo_link.update': 'founder.action.linkUpdate',
  'platform.usage_price.set': 'founder.action.priceSet',
  'platform.spend_limit.set': 'founder.action.limitSet',
  'platform.spend_limit.delete': 'founder.action.limitDelete',
  'platform.spend_limit.restore': 'founder.action.limitRestore',
  'platform.kill_switch.activate': 'founder.action.killActivate',
  'platform.kill_switch.release': 'founder.action.killRelease',
  'platform.organization.create': 'founder.action.orgCreate',
  'platform.organization.set_status': 'founder.action.orgStatus',
  'platform.subscription.create': 'founder.action.subCreate',
  'platform.subscription.change_plan': 'founder.action.subChangePlan',
  'platform.subscription.set_status': 'founder.action.subStatus',
  'platform.subscription.set_overrides': 'founder.action.subOverrides',
  'platform.user.manage': 'founder.action.userManage',
  'platform.user.reset_mfa': 'founder.action.userResetMfa',
  'platform.flag.upsert': 'founder.action.flagUpsert',
  'platform.flag.override': 'founder.action.flagOverride',
  'platform.audit.list': 'founder.action.auditList',
  'team.invitation.accept': 'founder.action.invitationAccept',
};

export function actionLabel(action: string): MessageKey | null {
  return ACTION_LABEL[action] ?? null;
}

/** Reads (listing pages) are audited too, but they are not news for "Agora". */
export function isReadAction(action: string): boolean {
  return action.endsWith('.list') || action.endsWith('.get');
}

/** The audit row of an event (the overview's activity has no target, the audit row does). */
export function auditEventHref(e: { id: string; action: string }): string {
  return `/founder/auditoria?action=${encodeURIComponent(e.action)}&evento=${encodeURIComponent(e.id)}#evento-${e.id}`;
}

/** The exact page of an audited record, when the console has one. */
export function targetHref(e: { targetType: string | null; targetId: string | null; organizationId: string | null }): string | null {
  const id = e.targetId;
  switch (e.targetType) {
    case 'plan':
      return id ? `/founder/planos?plano=${id}` : '/founder/planos';
    case 'promo_code':
      return id ? `/founder/promocoes/codigos/${id}` : '/founder/promocoes';
    case 'promo_link':
      return id ? `/founder/promocoes#link-${id}` : '/founder/promocoes#links';
    case 'organization':
      return id ? `/founder/clinicas/${id}` : '/founder/clinicas';
    case 'subscription':
      return e.organizationId ? `/founder/clinicas/${e.organizationId}#assinatura` : '/founder/clinicas';
    case 'spend_limit':
      return '/founder/gastos#limites';
    case 'usage_price':
      return '/founder/gastos#precos';
    case 'kill_switch':
      return id && id !== 'platform' ? `/founder/clinicas/${id}` : '/founder/gastos#kill-switch';
    default:
      return e.organizationId ? `/founder/clinicas/${e.organizationId}` : null;
  }
}
