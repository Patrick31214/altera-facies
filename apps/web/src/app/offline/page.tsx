import { Logo } from '@af/ui';
import { translator } from '@/i18n';

export const dynamic = 'force-static';

/** Precached by the service worker: shown when a page that was never opened is requested offline. */
export default function OfflinePage() {
  // Static (precached for every person): the default language.
  const t = translator('pt-BR');
  return (
    <main className="offline-page">
      <Logo size={48} decorative />
      <h1>{t('platform.offline.title')}</h1>
      <p>{t('platform.offline.body')}</p>
      {/* A full page load (not a client navigation) is what retries the network. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a className="offline-page__retry" href="/inicio">
        {t('platform.offline.retry')}
      </a>
    </main>
  );
}
