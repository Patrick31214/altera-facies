'use client';

import {
  Buildings,
  CalendarBlank,
  ChartLineUp,
  ChatCircle,
  ClipboardText,
  Coins,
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
  Package,
  Question,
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
  type Icon as PhosphorIcon,
} from '@phosphor-icons/react';
import { Icon } from '@af/ui';

const ICONS: Record<string, PhosphorIcon> = {
  Buildings,
  CalendarBlank,
  ChartLineUp,
  ChatCircle,
  ClipboardText,
  Coins,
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
  Package,
  Question,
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

/** Named Phosphor icon (Light weight) usable from server components through a string name. */
export function NamedIcon({ name, label }: { name: string; label?: string }) {
  const icon = ICONS[name] ?? Question;
  return <Icon icon={icon} label={label} />;
}
