'use client';

import { Button } from '@af/ui';
import { useEffect, useState } from 'react';
import { isIos } from '../platform';
import { usePwa } from './PwaProvider';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Android/desktop: the browser's install prompt, captured to show it from our own button. */
export function useInstallPrompt() {
  const [event, setEvent] = useState<BeforeInstallPromptEvent | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      e.preventDefault();
      setEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', on);
    return () => window.removeEventListener('beforeinstallprompt', on);
  }, []);
  return event
    ? async () => {
        await event.prompt();
        setEvent(null);
      }
    : null;
}

/**
 * The short iOS install guide (Compartilhar → Adicionar à Tela de Início), shown before push is
 * offered in Safari, because iOS sends push only to installed web apps (16.4+).
 */
export function InstallGuide({ onDone }: { onDone?: () => void }) {
  const { env, messages: m } = usePwa();
  const prompt = useInstallPrompt();
  return (
    <section className="af-install" aria-labelledby="af-install-title">
      <h2 id="af-install-title" className="af-install__title">
        {m.installTitle}
      </h2>
      {isIos(env) ? (
        <>
          <p className="af-install__intro">{m.installIntro}</p>
          <ol className="af-install__steps">
            <li>
              <ShareGlyph /> {m.installStep1}
            </li>
            <li>
              <AddGlyph /> {m.installStep2}
            </li>
            <li>{m.installStep3}</li>
          </ol>
        </>
      ) : (
        prompt && (
          <Button variant="primary" onClick={() => void prompt()}>
            {m.installButton}
          </Button>
        )
      )}
      {onDone && (
        <Button variant="ghost" onClick={onDone}>
          {m.installDone}
        </Button>
      )}
    </section>
  );
}

function ShareGlyph() {
  return (
    <svg className="af-install__glyph" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M12 3v12M8 7l4-4 4 4M6 11v9h12v-9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function AddGlyph() {
  return (
    <svg className="af-install__glyph" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M12 8v8M8 12h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
