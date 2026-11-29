'use client';

import { useToast } from '@af/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '@/lib/app-context';

/** Copies text to the clipboard; `copied` stays true for a moment so the button can say "Copiado". */
export function useCopy(): { copied: boolean; copy: (text: string) => Promise<void> } {
  const t = useT();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      } catch {
        toast.error(t('auth.copyFailed'));
      }
    },
    [t, toast],
  );
  return { copied, copy };
}

/** Offers a text file to the browser's downloads. */
export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
