import type { MessageKey } from '@/i18n';

/**
 * Clinic modules in the navigation. `built: false` = the engine arrives in a later build and the
 * page shows "Em breve" (law 14). Slugs are the pt-BR URLs.
 */
export interface ModuleEntry {
  readonly slug: string;
  readonly label: MessageKey;
  readonly icon: string;
  readonly built: boolean;
}

export const CLINIC_MODULES: readonly ModuleEntry[] = [
  { slug: 'inicio', label: 'shell.nav.home', icon: 'House', built: true },
  { slug: 'agenda', label: 'shell.nav.agenda', icon: 'CalendarBlank', built: true },
  { slug: 'pacientes', label: 'shell.nav.patients', icon: 'Users', built: true },
  { slug: 'estudio-3d', label: 'shell.nav.studio', icon: 'Cube', built: true },
  { slug: 'face-ai', label: 'shell.nav.faceAi', icon: 'ScanSmiley', built: true },
  { slug: 'fotos', label: 'shell.nav.photos', icon: 'Images', built: true },
  { slug: 'beauty-plans', label: 'shell.nav.beautyPlans', icon: 'Sparkle', built: false },
  { slug: 'mensagens', label: 'shell.nav.messages', icon: 'ChatCircle', built: true },
  { slug: 'cuidados', label: 'shell.nav.care', icon: 'Heartbeat', built: true },
  { slug: 'estoque', label: 'shell.nav.stock', icon: 'Package', built: false },
  { slug: 'financeiro', label: 'shell.nav.finance', icon: 'Wallet', built: true },
  { slug: 'marketing', label: 'shell.nav.marketing', icon: 'Megaphone', built: true },
  // Build 2 · Voice Clinic (screen 8) and Emergency Assist (screen 9)
  { slug: 'voz', label: 'shell.nav.voice', icon: 'Microphone', built: true },
  { slug: 'emergencia', label: 'shell.nav.emergency', icon: 'FirstAid', built: true },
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
