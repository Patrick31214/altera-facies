'use client';

import { Button } from '@af/ui';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApp } from '@/lib/app-context';
import { Paragraphs } from '../parts';
import type { HelpArticle } from '../types';
import { useHelpParent } from './NewTicketOverlay';

/** One help-center article (/ajuda/artigos/[slug]), with the way to a ticket when it did not help. */
export function ArticleOverlay({ mode, article, requestedLocale }: { mode: 'intercepted' | 'page'; article: HelpArticle; requestedLocale: string }) {
  const { t } = useApp();
  const parent = useHelpParent();
  return (
    <RouteSheet mode={mode} parentHref={parent} size="lg" eyebrow={t('support.help.article', { ref: article.ref })} title={article.title} description={article.summary || undefined}>
      <article className="stack stack--lg">
        {article.locale !== requestedLocale && <p className="muted small">{t('support.help.otherLocale')}</p>}
        <div>
          <Paragraphs text={article.body} />
        </div>
        <div>
          <Button variant="ghost" href={`/ajuda/novo${parent.includes('?') ? parent.slice(parent.indexOf('?')) : ''}`}>
            {t('support.help.newTicket')}
          </Button>
        </div>
      </article>
    </RouteSheet>
  );
}
