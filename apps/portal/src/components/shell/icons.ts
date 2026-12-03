import { CalendarBlank, ChatCircleText, ClipboardText, Heartbeat, House, Images, ShieldCheck, Sparkle, Ticket, UserCircle, Wallet } from '@af/ui/icons';
import type { PhosphorIcon } from '@af/ui';
import type { SectionIcon } from '@/lib/sections';

/** The glyph of each section icon (sections added later pick one of these). */
export const SECTION_ICONS: Record<SectionIcon, PhosphorIcon> = {
  home: House,
  calendar: CalendarBlank,
  care: Heartbeat,
  messages: ChatCircleText,
  photos: Images,
  profile: UserCircle,
  plan: Sparkle,
  passport: Ticket,
  documents: ClipboardText,
  payments: Wallet,
  privacy: ShieldCheck,
};
