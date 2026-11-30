'use client';

import { useEffect, useState } from 'react';

/** A link with a copy button; optionally remembers the visitor's own referral code (this browser only). */
export function CopyLink({ url, copyLabel, copiedLabel, rememberCode }: { url: string; copyLabel: string; copiedLabel: string; rememberCode?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!rememberCode) return;
    try {
      localStorage.setItem('af-site-referral', rememberCode);
    } catch {
      // Private mode: the landing simply shows the "join" text instead of the position.
    }
  }, [rememberCode]);
  return (
    <div className="copy">
      <code>{url}</code>
      <button
        type="button"
        className="btn btn--ink"
        onClick={() => {
          void navigator.clipboard.writeText(url).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? copiedLabel : copyLabel}
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {copied ? copiedLabel : ''}
      </span>
    </div>
  );
}
