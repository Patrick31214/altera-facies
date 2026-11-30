'use client';

import { Check, Checks, Sparkle } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useUiText } from '../provider/context';
import { Icon } from './Icon';

export type ChatDirection = 'in' | 'out' | 'ai';

export interface ChatBubbleProps {
  /** in = from the patient/contact, out = sent by the clinic, ai = sent automatically by the AI. */
  direction: ChatDirection;
  children: ReactNode;
  /** AI agent name for the label ("Care AI" → "automática · Care AI"). */
  agent?: string;
  /** Overrides the whole AI label text. */
  aiLabel?: string;
  /** Time shown under the bubble ("09:12"). */
  time?: ReactNode;
  /** Delivery status of outgoing messages. */
  status?: 'sent' | 'delivered' | 'read';
  /** Attachment (photo, document) shown above the text. */
  media?: ReactNode;
  /** Sender name (group conversations, internal notes). */
  author?: ReactNode;
  className?: string;
}

/** Chat bubble: incoming, outgoing, and automatic AI messages with their label (screens 10, 12). */
export function ChatBubble({
  direction,
  children,
  agent,
  aiLabel,
  time,
  status,
  media,
  author,
  className,
}: ChatBubbleProps) {
  const { t, format } = useUiText();
  const label = aiLabel ?? (agent ? format(t.chat.aiLabel, { agent }) : t.chat.aiLabelGeneric);
  const statusText =
    status === 'read' ? t.chat.read : status === 'delivered' ? t.chat.delivered : t.chat.sent;
  return (
    <div className={cx('af-bubble-row', `af-bubble-row--${direction}`, className)}>
      <div className={cx('af-bubble', `af-bubble--${direction}`)}>
        {direction === 'ai' && (
          <span className="af-bubble__ai">
            <Icon icon={Sparkle} size={12} />
            {label}
          </span>
        )}
        {author && <span className="af-bubble__author">{author}</span>}
        {media && <div className="af-bubble__media">{media}</div>}
        <div className="af-bubble__text">{children}</div>
      </div>
      {(time !== undefined || status) && (
        <span className="af-bubble__meta">
          {time}
          {status && direction !== 'in' && (
            <span className={cx('af-bubble__status', status === 'read' && 'af-bubble__status--read')}>
              <Icon icon={status === 'sent' ? Check : Checks} size={14} label={statusText} />
            </span>
          )}
        </span>
      )}
    </div>
  );
}

export interface QuickReplyOption {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface QuickReplyChipsProps {
  options: readonly QuickReplyOption[];
  onSelect: (value: string) => void;
  /** The chosen reply stays highlighted (screen 12 "Inchaço leve"). */
  selected?: string;
  /** Accessible group name (defaults to "Respostas rápidas"). */
  'aria-label'?: string;
  className?: string;
}

/** Quick-reply chips under a message. */
export function QuickReplyChips({ options, onSelect, selected, className, ...rest }: QuickReplyChipsProps) {
  const { t } = useUiText();
  return (
    <div
      role="group"
      aria-label={rest['aria-label'] ?? t.chat.quickReplies}
      className={cx('af-chips', className)}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          disabled={option.disabled}
          aria-pressed={selected === undefined ? undefined : selected === option.value}
          className={cx('af-chip', selected === option.value && 'af-chip--selected')}
          onClick={() => onSelect(option.value)}
        >
          {option.icon && (
            <span className="af-chip__icon" aria-hidden="true">
              {option.icon}
            </span>
          )}
          {option.label}
        </button>
      ))}
    </div>
  );
}
