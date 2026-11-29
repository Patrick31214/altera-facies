'use client';

import { Microphone, Sparkle } from '@phosphor-icons/react';
import { useEffect, useState, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useUiText } from '../provider/context';
import { Icon } from './Icon';
import { Kbd } from './Typography';

export interface CopilotBarProps {
  /** Opens the Copilot (command palette / sheet) — the app routes it. */
  onOpen: () => void;
  /** Voice question; omit to hide the microphone. */
  onVoice?: () => void;
  /** Main prompt (defaults to "Pergunte ao Copilot…"). */
  placeholder?: string;
  /** Example questions after the prompt ("“quanto lucrei este mês?”, “tenho estoque para amanhã?”"). */
  examples?: ReactNode;
  /** Listen for ⌘K / Ctrl+K anywhere on the page. */
  shortcut?: boolean;
  className?: string;
}

function isApplePlatform(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform;
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** The "Pergunte ao Copilot…" entry with the ⌘K hint (screen 1). It opens the Copilot; it never acts alone. */
export function CopilotBar({
  onOpen,
  onVoice,
  placeholder,
  examples,
  shortcut = true,
  className,
}: CopilotBarProps) {
  const { t } = useUiText();
  const [apple, setApple] = useState(true);

  useEffect(() => {
    const detected = isApplePlatform();
    // Read once on mount; the server render cannot know the platform.
    const frame = requestAnimationFrame(() => setApple(detected));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!shortcut) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcut, onOpen]);

  const keys = apple ? '⌘K' : 'Ctrl K';
  return (
    <div className={cx('af-copilot', className)}>
      <button
        type="button"
        className="af-copilot__open"
        onClick={onOpen}
        aria-keyshortcuts={shortcut ? (apple ? 'Meta+K' : 'Control+K') : undefined}
      >
        <span className="af-copilot__icon" aria-hidden="true">
          <Icon icon={Sparkle} size={16} />
        </span>
        <span className="af-copilot__text">
          {placeholder ?? t.copilot.placeholder}
          {examples && <span className="af-copilot__examples"> {examples}</span>}
        </span>
        {shortcut && <Kbd className="af-copilot__kbd">{keys}</Kbd>}
      </button>
      {onVoice && (
        <button type="button" className="af-copilot__voice" aria-label={t.copilot.voice} onClick={onVoice}>
          <Icon icon={Microphone} size={16} />
        </button>
      )}
    </div>
  );
}
