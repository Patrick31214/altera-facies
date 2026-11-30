'use client';

import { useEffect, useState } from 'react';
import { CopyLink } from './CopyLink';

interface Labels {
  title: string;
  body: string;
  position: string;
  copy: string;
  copied: string;
  join: string;
  cta: string;
  loading: string;
}

/** This browser's own referral code (kept after confirming) and its current position. */
async function ownPosition(): Promise<{ code: string; position: number } | null> {
  let code: string | null = null;
  try {
    code = localStorage.getItem('af-site-referral');
  } catch {
    code = null;
  }
  if (!code || !/^[A-Za-z0-9_-]{4,40}$/.test(code)) return null;
  try {
    const r = await fetch(`/v1/public/waitlist/status?code=${encodeURIComponent(code)}`, { headers: { accept: 'application/json' } });
    if (!r.ok) return null;
    const s = (await r.json()) as { position: number };
    return { code, position: s.position };
  } catch {
    return null;
  }
}

/**
 * "Indique colegas e suba na fila": the visitor's own position and referral link when this browser
 * confirmed a sign-up (the code is kept in localStorage), otherwise the invitation to join.
 */
export function ReferralCard({ labels: l, siteLocale, listHref }: { labels: Labels; siteLocale: string; listHref: string }) {
  const [state, setState] = useState<{ code: string; position: number } | 'none' | 'loading'>('loading');
  useEffect(() => {
    let alive = true;
    void ownPosition().then((s) => {
      if (alive) setState(s ?? 'none');
    });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="panel referral">
      <div>
        <h2 className="title" style={{ fontSize: '1.6rem', marginBottom: 4 }}>
          {l.title}
        </h2>
        <p className="muted small" style={{ margin: '0 0 12px' }}>
          {l.body}
        </p>
        {typeof state === 'object' ? (
          <CopyLink url={`${location.origin}/${siteLocale}?ref=${state.code}`} copyLabel={l.copy} copiedLabel={l.copied} />
        ) : (
          <p className="small" aria-live="polite">
            {state === 'loading' ? l.loading : l.join}{' '}
            {state === 'none' ? (
              <a href={listHref} data-track="cta_click">
                {l.cta}
              </a>
            ) : null}
          </p>
        )}
      </div>
      {typeof state === 'object' ? (
        <p className="referral__pos" style={{ margin: 0 }}>
          <span className="referral__n">#{state.position}</span>
          <br />
          <span className="muted small">{l.position}</span>
        </p>
      ) : null}
    </div>
  );
}
