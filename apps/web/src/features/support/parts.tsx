'use client';

import { Pill, type PillTone } from '@af/ui';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import './support.css';

export const priorityTone: Record<string, PillTone> = { low: 'line', normal: 'ink', high: 'warn', urgent: 'err' };
export const statusTone: Record<string, PillTone> = { open: 'warn', pending_customer: 'line', pending_internal: 'toxin', resolved: 'ok', closed: 'line' };

export function PriorityPill({ priority }: { priority: string }) {
  const { t } = useApp();
  return <Pill tone={priorityTone[priority] ?? 'line'}>{t(`support.priority.${priority}` as MessageKey)}</Pill>;
}

export function StatusPill({ status, team = false }: { status: string; team?: boolean }) {
  const { t } = useApp();
  const key = team && status === 'pending_customer' ? 'support.statusTeam.pending_customer' : `support.status.${status}`;
  return <Pill tone={statusTone[status] ?? 'line'}>{t(key as MessageKey)}</Pill>;
}

/** Relative time ("há 5 min") or a short date for older items. */
export function useWhen() {
  const { locale } = useApp();
  return (iso: string) => {
    const diff = Date.now() - new Date(iso).getTime();
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
    if (diff < 60_000) return rtf.format(0, 'minute');
    if (diff < 3_600_000) return rtf.format(-Math.round(diff / 60_000), 'minute');
    if (diff < 86_400_000) return rtf.format(-Math.round(diff / 3_600_000), 'hour');
    return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
  };
}

/** Plain-text paragraphs of a message or article body (no HTML is ever rendered from content). */
export function Paragraphs({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i} className="sp-paragraph">
          {p}
        </p>
      ))}
    </>
  );
}

export function durationLabel(seconds: number, locale: string): string {
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}m${String(s).padStart(2, '0')}s`;
  }
  const h = seconds / 3600;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(h)}h`;
}
