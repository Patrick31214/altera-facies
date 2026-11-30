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
  { slug: 'agenda', label: 'shell.nav.agenda', icon: 'CalendarBlank', built: false },
  { slug: 'pacientes', label: 'shell.nav.patients', icon: 'Users', built: false },
  { slug: 'estudio-3d', label: 'shell.nav.studio', icon: 'Cube', built: false },
  { slug: 'face-ai', label: 'shell.nav.faceAi', icon: 'ScanSmiley', built: false },
  { slug: 'fotos', label: 'shell.nav.photos', icon: 'Images', built: false },
  { slug: 'beauty-plans', label: 'shell.nav.beautyPlans', icon: 'Sparkle', built: false },
  { slug: 'mensagens', label: 'shell.nav.messages', icon: 'ChatCircle', built: false },
  { slug: 'cuidados', label: 'shell.nav.care', icon: 'Heartbeat', built: false },
  { slug: 'estoque', label: 'shell.nav.stock', icon: 'Package', built: false },
  { slug: 'financeiro', label: 'shell.nav.finance', icon: 'Wallet', built: false },
  { slug: 'marketing', label: 'shell.nav.marketing', icon: 'Megaphone', built: false },
];

/** Pages of later builds that are reachable but not built yet. */
export const COMING_SOON_SLUGS = new Map<string, MessageKey>([
  ...CLINIC_MODULES.filter((m) => !m.built).map((m) => [m.slug, m.label] as const),
  ['ajuda', 'shell.nav.help'],
]);

export const FOUNDER_COMING_SOON = new Map<string, MessageKey>([
  ['parceiros', 'shell.founder.partners'],
  ['afiliados', 'shell.founder.affiliates'],
  ['agentes', 'shell.founder.agents'],
  ['pre-lancamento', 'shell.founder.prelaunch'],
  ['suporte', 'shell.founder.support'],
  ['paises', 'shell.founder.countries'],
]);
