'use client';

import { Button, Field, NumberInput, Pill, SegmentedControl, Select, TextInput, Textarea } from '@af/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt } from '../../founder/shared';
import { ReasonModal } from '../../founder/ReasonModal';
import type { KbArticle, KbArticleFull, SupportSettings } from '../types';
import { useDeskParent } from './SettingsOverlay';

const LOCALES = ['pt-BR', 'en', 'es'] as const;
type Loc = (typeof LOCALES)[number];

/** /founder/suporte/artigos: every article with its status per language. */
export function KbListOverlay({ mode, articles, categories }: { mode: 'intercepted' | 'page'; articles: readonly KbArticle[]; categories: SupportSettings['categories'] }) {
  const { t, can } = useApp();
  const parent = useDeskParent();
  const catName = (id: string | null) => categories.find((c) => c.id === id)?.name['pt-BR'] ?? '—';
  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      size="lg"
      eyebrow={t('support.desk.title')}
      title={t('support.kb.title')}
      headerAside={
        can('platform.kb.manage', { kind: 'platform' }) ? (
          <Button size="sm" href="/founder/suporte/artigos/novo">
            {t('support.kb.new')}
          </Button>
        ) : undefined
      }
    >
      <ul className="sp-list">
        {articles.map((a) => {
          const pt = a.locales.find((l) => l.locale === 'pt-BR');
          const title = pt?.published?.title ?? pt?.draft?.title ?? a.slug;
          return (
            <li key={a.id}>
              <Link className="sp-item" href={`/founder/suporte/artigos/${a.id}`}>
                <span className="sp-item__top">
                  <strong>
                    {a.ref} · {title}
                  </strong>
                  <span className="muted small">{catName(a.categoryId)}</span>
                </span>
                <span className="sp-item__meta">
                  {a.locales.map((l) => (
                    <Pill key={l.locale} tone={l.published ? 'ok' : l.draft ? 'warn' : 'line'}>
                      {l.locale} · {l.published ? t('support.kb.published') : l.draft ? t('support.kb.draft') : t('support.kb.missing')}
                    </Pill>
                  ))}
                  <span>{t(`support.kb.audience.${a.audience}` as MessageKey)}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </RouteSheet>
  );
}

/** /founder/suporte/artigos/[articleId] (or /novo): write per language, publish, see the history. */
export function KbEditorOverlay({ mode, article, categories }: { mode: 'intercepted' | 'page'; article: KbArticleFull | null; categories: SupportSettings['categories'] }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const fmt = useFmt();
  const manage = can('platform.kb.manage', { kind: 'platform' });
  const [locale, setLocale] = useState<Loc>('pt-BR');
  const loc = article?.locales.find((l) => l.locale === locale);
  const [meta, setMeta] = useState({ slug: article?.slug ?? '', categoryId: article?.categoryId ?? '', audience: article?.audience ?? 'both', position: article?.position ?? 1 });
  const [content, setContent] = useState<Record<Loc, { title: string; summary: string; body: string }>>(() =>
    Object.fromEntries(LOCALES.map((l) => {
      const x = article?.locales.find((y) => y.locale === l);
      const v = x?.draft ?? x?.published;
      return [l, { title: v?.title ?? '', summary: v?.summary ?? '', body: v?.body ?? '' }];
    })) as Record<Loc, { title: string; summary: string; body: string }>,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirm, setConfirm] = useState<'unpublish' | 'trash' | null>(null);
  const c = content[locale];
  const valid = c.title.trim().length >= 3 && c.body.trim().length > 0 && (article !== null || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(meta.slug));
  const setC = (patch: Partial<{ title: string; summary: string; body: string }>) => setContent((all) => ({ ...all, [locale]: { ...all[locale], ...patch } }));

  const save = async (): Promise<string> => {
    const body = { title: c.title.trim(), summary: c.summary.trim(), body: c.body.trim() };
    if (!article) {
      const r = await call((api) => api.POST('/founder/help/articles', { body: { slug: meta.slug, categoryId: meta.categoryId || null, audience: meta.audience as 'both', position: meta.position, locale, ...body } }));
      return r.id;
    }
    await call((api) => api.PATCH('/founder/help/articles/{articleId}', { params: { path: { articleId: article.id } }, body: { categoryId: meta.categoryId || null, audience: meta.audience as 'both', position: meta.position } }));
    await call((api) => api.PUT('/founder/help/articles/{articleId}/locales/{locale}', { params: { path: { articleId: article.id, locale } }, body }));
    return article.id;
  };
  const go = (key: string, fn: () => Promise<void>) =>
    void (async () => {
      setBusy(key);
      setError(null);
      try {
        await fn();
      } catch (e) {
        setError(e);
      } finally {
        setBusy(null);
      }
    })();

  return (
    <RouteSheet mode={mode} parentHref="/founder/suporte/artigos" size="xl" eyebrow={article ? article.ref : t('support.kb.title')} title={article ? (content['pt-BR'].title || article.slug) : t('support.kb.new')} description={article ? t('support.kb.views', { count: article.viewCount }) : undefined}>
      <WithOverlay>
        {(overlay) => (
          <div className="stack stack--lg">
            <div className="founder-fields">
              <Field label={t('support.kb.slug')} required error={fieldError(t, error, 'slug')}>
                <TextInput value={meta.slug} maxLength={120} disabled={!manage || article !== null} onChange={(e) => setMeta((m) => ({ ...m, slug: e.target.value.toLowerCase() }))} />
              </Field>
              <Field label={t('support.new.category')} optional>
                <Select value={meta.categoryId} placeholder="—" disabled={!manage} onValueChange={(v) => setMeta((m) => ({ ...m, categoryId: v }))} options={categories.map((x) => ({ value: x.id, label: x.name['pt-BR'] }))} />
              </Field>
              <Field label={t('support.kb.audience')}>
                <Select value={meta.audience} disabled={!manage} onValueChange={(v) => setMeta((m) => ({ ...m, audience: v }))} options={(['both', 'in_app', 'public'] as const).map((x) => ({ value: x, label: t(`support.kb.audience.${x}` as MessageKey) }))} />
              </Field>
              <Field label={t('support.kb.position')}>
                <NumberInput value={meta.position} min={0} max={10_000} disabled={!manage} onValueChange={(v) => setMeta((m) => ({ ...m, position: v ?? 0 }))} />
              </Field>
            </div>
            <SegmentedControl aria-label={t('support.kb.locale')} value={locale} onValueChange={(v) => setLocale(v)} options={LOCALES.map((l) => ({ value: l, label: l }))} />
            {loc && (
              <p className="muted small">
                {loc.published ? `${t('support.kb.published')} · ${t('support.kb.version', { n: loc.published.version })}` : ''}
                {loc.draft ? ` · ${t('support.kb.draft')} · ${t('support.kb.version', { n: loc.draft.version })}` : ''}
              </p>
            )}
            <Field label={t('support.kb.titleField')} required error={fieldError(t, error, 'title')}>
              <TextInput value={c.title} maxLength={200} disabled={!manage} onChange={(e) => setC({ title: e.target.value })} />
            </Field>
            <Field label={t('support.kb.summary')} optional>
              <TextInput value={c.summary} maxLength={500} disabled={!manage} onChange={(e) => setC({ summary: e.target.value })} />
            </Field>
            <Field label={t('support.kb.body')} required error={fieldError(t, error, 'body')}>
              <Textarea value={c.body} rows={12} maxLength={100_000} disabled={!manage} onChange={(e) => setC({ body: e.target.value })} />
            </Field>
            {manage && (
              <div className="sp-row">
                <Button
                  variant="ghost"
                  loading={busy === 'draft'}
                  disabled={!valid}
                  onClick={() =>
                    go('draft', async () => {
                      const id = await save();
                      if (!article) router.replace(`/founder/suporte/artigos/${id}`);
                      else overlay.closeAfterSave();
                    })
                  }
                >
                  {t('support.kb.saveDraft')}
                </Button>
                <Button
                  loading={busy === 'publish'}
                  disabled={!valid}
                  onClick={() =>
                    go('publish', async () => {
                      const id = await save();
                      await call((api) => api.POST('/founder/help/articles/{articleId}/locales/{locale}/publish', { params: { path: { articleId: id, locale } }, body: {} }));
                      overlay.closeAfterSave();
                    })
                  }
                >
                  {t('support.kb.publish')}
                </Button>
                {loc?.published && (
                  <Button variant="ghost" onClick={() => setConfirm('unpublish')}>
                    {t('support.kb.unpublish')}
                  </Button>
                )}
                {article && (
                  <Button variant="quiet" onClick={() => setConfirm('trash')}>
                    {t('support.kb.trash')}
                  </Button>
                )}
              </div>
            )}
            {article && article.history.length > 0 && (
              <section className="stack" aria-labelledby="kb-history">
                <h3 id="kb-history" className="af-eyebrow">
                  {t('support.kb.history')}
                </h3>
                <ul className="sp-team">
                  {article.history.map((v) => (
                    <li key={v.id}>
                      <span>
                        {v.locale} · {t('support.kb.version', { n: v.version })} · {v.title}
                      </span>
                      <span className="muted">
                        {v.status === 'published' ? t('support.kb.published') : v.status === 'draft' ? t('support.kb.draft') : v.publishedAt ? fmt.date(v.publishedAt) : '—'}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <ActionError error={error} />
            <ReasonModal
              open={confirm !== null}
              onOpenChange={(o) => !o && setConfirm(null)}
              danger={confirm === 'trash'}
              title={confirm === 'trash' ? t('support.kb.trash') : t('support.kb.unpublish')}
              confirmLabel={confirm === 'trash' ? t('support.kb.trash') : t('support.kb.unpublish')}
              onConfirm={async (reason) => {
                if (!article) return;
                if (confirm === 'trash') await call((api) => api.POST('/founder/help/articles/{articleId}/delete', { params: { path: { articleId: article.id } }, body: { reason } }));
                else await call((api) => api.POST('/founder/help/articles/{articleId}/locales/{locale}/unpublish', { params: { path: { articleId: article.id, locale } }, body: { reason } }));
                overlay.closeAfterSave();
              }}
            />
          </div>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
