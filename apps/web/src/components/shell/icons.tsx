import {
  Buildings,
  CalendarBlank,
  ChartLineUp,
  ChatCircle,
  ClipboardText,
  Coins,
  CreditCard,
  Cube,
  GearSix,
  Globe,
  Handshake,
  Heartbeat,
  House,
  Images,
  Key,
  Lifebuoy,
  Megaphone,
  Microphone,
  FirstAid,
  Package,
  Question,
  Receipt,
  RocketLaunch,
  ScanSmiley,
  ShieldCheck,
  Sparkle,
  Tag,
  Ticket,
  UserCircle,
  Users,
  UsersThree,
  Wallet,
  type IconComponent as PhosphorIcon,
} from '@af/ui/icons';
import { Icon } from '@af/ui';
import type { ReactNode } from 'react';

const ICONS: Record<string, PhosphorIcon> = {
  Buildings,
  CalendarBlank,
  ChartLineUp,
  ChatCircle,
  ClipboardText,
  Coins,
  CreditCard,
  Cube,
  GearSix,
  Globe,
  Handshake,
  Heartbeat,
  House,
  Images,
  Key,
  Lifebuoy,
  Megaphone,
  Microphone,
  FirstAid,
  Package,
  Question,
  Receipt,
  RocketLaunch,
  ScanSmiley,
  ShieldCheck,
  Sparkle,
  Tag,
  Ticket,
  UserCircle,
  Users,
  UsersThree,
  Wallet,
};

/**
 * Named Phosphor icon (Light weight) for server components. Rendered on the server, the SVG travels in
 * the page payload instead of the JavaScript bundle (first-load budget).
 */
export function NamedIcon({ name, label }: { name: string; label?: string }) {
  const icon = ICONS[name] ?? Question;
  return <Icon icon={icon} label={label} />;
}

/** Icons of the navigation, rendered on the server and handed to the (client) shell by name. */
export type NavIcons = Readonly<Record<string, ReactNode>>;

export function navIcons(names: readonly string[]): NavIcons {
  return Object.fromEntries(names.map((name) => [name, <NamedIcon key={name} name={name} />]));
}
