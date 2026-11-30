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

/** Sizes in the reader's locale ("1,2 MB"). */
export function useBytes() {
  const { locale } = useApp();
  return (n: number) => {
    const units = ['byte', 'kilobyte', 'megabyte'] as const;
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return new Intl.NumberFormat(locale, { style: 'unit', unit: units[i], unitDisplay: 'short', maximumFractionDigits: i ? 1 : 0 }).format(v);
  };
}

export interface ShownAttachment {
  readonly objectId: string | null;
  readonly name: string;
  readonly size: number;
  readonly status: 'processing' | 'available' | 'quarantined' | 'rejected' | 'missing';
  readonly url: string | null;
}

/** A message's attachments: a link once the file was scanned, its state otherwise. */
export function AttachmentList({ items }: { items: readonly ShownAttachment[] }) {
  const { t } = useApp();
  const bytes = useBytes();
  if (!items.length) return null;
  return (
    <ul className="sp-attachments" aria-label={t('support.attach.list')}>
      {items.map((a, i) => (
        <li key={a.objectId ?? `${a.name}-${String(i)}`} className="sp-attachment">
          {a.url ? (
            <a href={a.url} target="_blank" rel="noopener noreferrer" download={a.name}>
              {a.name}
            </a>
          ) : (
            <span>{a.name}</span>
          )}
          <span className="muted small">
            {bytes(a.size)}
            {a.status !== 'available' && ` · ${t(`support.attach.status.${a.status}`)}`}
          </span>
        </li>
      ))}
    </ul>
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
