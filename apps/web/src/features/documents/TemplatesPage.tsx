'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, Checkbox, EmptyState, Pill, Skeleton, TopBar, useToast } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { TemplateList } from './types';
import './documents.css';

/**
 * Document templates of the organization (`/documentos/modelos`): the clinic's own templates with
 * their published version, pending draft and linked procedures, and the built-in templates still
 * to install. Each template opens over this page (`/documentos/modelos/<id>`).
 */
export function TemplatesPage() {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const [list, setList] = useState<TemplateList | null>(null);
  const [archived, setArchived] = useState(false);
  const [failed, setFailed] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);

  const load = useCallback(
    () =>
      call((api) =>
        api.GET('/documents/templates', { params: { query: { archived: archived ? 'true' : 'false' } } }),
      ).then(
        (r) => {
          setFailed(false);
          setList(r);
        },
        () => setFailed(true),
      ),
    [call, archived],
  );

  // Reload when a template sheet closes (saved, published, archived).
  const own = pathname === '/documentos/modelos';
  const loaded = useRef<string | null>(null);
  const key = `${selection.orgId}:${archived}`;
  useEffect(() => {
    if (loaded.current === key && !own) return;
    loaded.current = key;
    void load();
  }, [load, own, key]);

  const manage = can('documents.template.manage');
  const install = async (templateKey: string) => {
    setInstalling(templateKey);
    try {
      const r = await call((api) => api.POST('/documents/templates/install', { body: { templateKey } }));
      toast.success(t('documents.templates.installedToast'));
      router.push(`/documentos/modelos/${r.id}`, { scroll: false });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
    } finally {
      setInstalling(null);
    }
  };

  const header = (
    <TopBar
      title={t('documents.templates.title')}
      subtitle={t('documents.templates.subtitle')}
      actions={
        <>
          {manage && (
            <Button href="/documentos/modelos/novo" variant="nacre" size="sm">
              {t('documents.templates.new')}
            </Button>
          )}
          <ClinicTopActions />
        </>
      }
    />
  );

  if (!can('documents.template.read')) {
    return (
      <div className="page">
        {header}
        <EmptyState size="roomy" title={t('documents.templates.noAccess')} />
      </div>
    );
  }

  const toInstall = list?.builtins.filter((b) => !b.installed) ?? [];
  return (
    <div className="page doc-page">
      {header}
      <Card
        eyebrow={archived ? t('documents.templates.archivedTitle') : t('documents.templates.installed')}
        count={list?.items.length || undefined}
        actions={
          <Checkbox
            label={t('documents.templates.showArchived')}
            checked={archived}
            onCheckedChange={setArchived}
          />
        }
      >
        {failed ? (
          <p role="alert">{t('documents.templates.loadFailed')}</p>
        ) : !list ? (
          <Skeleton height={200} />
        ) : list.items.length === 0 ? (
          <EmptyState
            size="compact"
            title={archived ? t('documents.templates.emptyArchived') : t('documents.templates.empty')}
          />
        ) : (
          <ul className="doc-list">
            {list.items.map((x) => (
              <li key={x.id}>
                <Link className="doc-row" href={`/documentos/modelos/${x.id}`} scroll={false}>
                  <span className="doc-row__main">
                    <span className="doc-row__title">{x.name}</span>
                    <span className="muted small">
                      {t(`documents.kind.${x.kind}`)} ·{' '}
                      {t('documents.templates.procedures', { n: x.procedureIds.length })}
                    </span>
                  </span>
                  <span className="doc-row__pills">
                    {x.publishedNumber ? (
                      <Pill size="sm" tone="ok">
                        {t('documents.templates.version', { n: x.publishedNumber })}
                      </Pill>
                    ) : (
                      <Pill size="sm" tone="line">
                        {t('documents.templates.unpublished')}
                      </Pill>
                    )}
                    {x.hasDraft && (
                      <Pill size="sm" tone="warn">
                        {t('documents.templates.draft')}
                      </Pill>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {!archived && manage && toInstall.length > 0 && (
        <Card eyebrow={t('documents.templates.builtins')} count={toInstall.length}>
          <p className="muted small">{t('documents.templates.builtinsHint')}</p>
          <ul className="doc-list">
            {toInstall.map((b) => (
              <li key={b.key} className="doc-row doc-row--static">
                <span className="doc-row__main">
                  <span className="doc-row__title">{b.name}</span>
                  <span className="muted small">{b.description}</span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  loading={installing === b.key}
                  onClick={() => void install(b.key)}
                >
                  {t('documents.templates.install')}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
