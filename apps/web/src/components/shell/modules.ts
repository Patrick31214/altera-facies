import type { MessageKey } from '@/i18n';

/**
 * Clinic modules in the navigation. `built: false` = the engine arrives in a later build and the
 * page shows "Em breve" (law 14). Slugs are the pt-BR URLs. `anyOf` lists the permissions the
 * module's pages read with (the server checks them on every call): the item shows only to someone
 * holding at least one of them in the selected organization or unit (law 4: the UI hides what the
 * server would refuse). No list = every member (the Daily Briefing filters its own sources).
 */
export interface ModuleEntry {
  readonly slug: string;
  readonly label: MessageKey;
  readonly icon: string;
  readonly built: boolean;
  readonly anyOf?: readonly string[];
}

export const CLINIC_MODULES: readonly ModuleEntry[] = [
  { slug: 'inicio', label: 'shell.nav.home', icon: 'House', built: true },
  { slug: 'agenda', label: 'shell.nav.agenda', icon: 'CalendarBlank', built: true, anyOf: ['agenda.appointment.read'] },
  { slug: 'pacientes', label: 'shell.nav.patients', icon: 'Users', built: true, anyOf: ['patients.patient.read'] },
  { slug: 'estudio-3d', label: 'shell.nav.studio', icon: 'Cube', built: true, anyOf: ['face3d.builtin.read', 'face3d.reconstruction.read'] },
  { slug: 'face-ai', label: 'shell.nav.faceAi', icon: 'ScanSmiley', built: true, anyOf: ['face_ai.analysis.read'] },
  { slug: 'fotos', label: 'shell.nav.photos', icon: 'Images', built: true, anyOf: ['patients.photo.read', 'clinical.session.read'] },
  { slug: 'beauty-plans', label: 'shell.nav.beautyPlans', icon: 'Sparkle', built: true, anyOf: ['plans.plan.read'] },
  { slug: 'mensagens', label: 'shell.nav.messages', icon: 'ChatCircle', built: true, anyOf: ['messaging.conversation.read'] },
  { slug: 'cuidados', label: 'shell.nav.care', icon: 'Heartbeat', built: true, anyOf: ['care.plan.read', 'care.protocol.read'] },
  { slug: 'estoque', label: 'shell.nav.stock', icon: 'Package', built: true, anyOf: ['stock.product.read', 'stock.lot.read', 'stock.alert.read', 'purchasing.order.read', 'purchasing.supplier.read', 'purchasing.suggestion.read'] },
  { slug: 'financeiro', label: 'shell.nav.finance', icon: 'Wallet', built: true, anyOf: ['finance.revenue.read', 'finance.cost.read', 'finance.cashflow.read', 'finance.receivable.read', 'finance.expense.read', 'finance.pricing.read', 'finance.settings.read'] },
  { slug: 'marketing', label: 'shell.nav.marketing', icon: 'Megaphone', built: true, anyOf: ['marketing.campaign.read', 'marketing.audience.read', 'marketing.segment.read', 'marketing.insight.read'] },
  // Build 2 · Voice Clinic (screen 8) and Emergency Assist (screen 9)
  { slug: 'voz', label: 'shell.nav.voice', icon: 'Microphone', built: true, anyOf: ['voice.dictation.use'] },
  { slug: 'emergencia', label: 'shell.nav.emergency', icon: 'FirstAid', built: true, anyOf: ['emergency.assist.use', 'emergency.protocol.read'] },
];

/** Pages of later builds that are reachable but not built yet. */
export const COMING_SOON_SLUGS = new Map<string, MessageKey>([
  ...CLINIC_MODULES.filter((m) => !m.built).map((m) => [m.slug, m.label] as const),
]);

export const FOUNDER_COMING_SOON = new Map<string, MessageKey>([
]);

/** Every icon the clinic navigation shows (rendered on the server, see NavIcons). */
export const CLINIC_NAV_ICONS: readonly string[] = [
  ...CLINIC_MODULES.map((m) => m.icon),
  'ClipboardText',
  'ShieldCheck',
  'Key',
  'Question',
  'GearSix',
  'UsersThree',
  'Receipt',
  'CreditCard',
];

/** Every icon the Founder console navigation shows. */
export const FOUNDER_NAV_ICONS: readonly string[] = [
  'ShieldCheck', 'House', 'ChartLineUp', 'Buildings', 'Tag', 'Ticket', 'Handshake', 'Users', 'UserCircle',
  'RocketLaunch', 'UsersThree', 'Lifebuoy', 'Receipt', 'Coins', 'Cube', 'ClipboardText', 'Globe',
];
