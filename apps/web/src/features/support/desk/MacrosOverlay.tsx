'use client';

import { Button, Field, Select, TextInput, Textarea } from '@af/ui';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError } from '../../founder/shared';
import type { Macro, SupportSettings } from '../types';
import { useDeskParent } from './SettingsOverlay';

/** /founder/suporte/macros: reply templates with variables, edited and trashed (restorable). */
export function MacrosOverlay({ mode, macros, categories }: { mode: 'intercepted' | 'page'; macros: readonly Macro[]; categories: SupportSettings['categories'] }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const parent = useDeskParent();
  const manage = can('platform.macro.manage', { kind: 'platform' });
  const [draft, setDraft] = useState<{ macroId?: string; name: string; body: string; setStatus: string; categoryId: string }>({ name: '', body: '', setStatus: '', categoryId: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  return (
    <RouteSheet mode={mode} parentHref={parent} size="lg" eyebrow={t('support.desk.title')} title={t('support.macros.title')}>
      <WithOverlay>
        {(overlay) => (
          <div className="stack stack--lg">
            <ul className="sp-list">
              {macros.map((m) => (
                <li key={m.id} className="sp-item">
                  <span className="sp-item__top">
                    <strong>{m.name}</strong>
                    <span className="muted small">{t('support.macros.uses', { count: m.usageCount })}</span>
                  </span>
                  <span className="small muted">{m.body}</span>
                  {manage && (
                    <span className="sp-row">
                      <Button size="sm" variant="ghost" onClick={() => setDraft({ macroId: m.id, name: m.name, body: m.body, setStatus: m.setStatus ?? '', categoryId: m.categoryId ?? '' })}>
                        {t('support.desk.suggestEdit')}
                      </Button>
                      <Button
                        size="sm"
                        variant="quiet"
                        loading={busy === m.id}
                        onClick={() =>
                          void (async () => {
                            setBusy(m.id);
                            try {
                              await call((api) => api.POST('/founder/support/macros/{macroId}/delete', { params: { path: { macroId: m.id } }, body: { restore: false } }));
                              overlay.closeAfterSave();
                            } catch (e) {
                              setError(e);
                            } finally {
                              setBusy(null);
                            }
                          })()
                        }
                      >
                        {t('support.macros.delete')}
                      </Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {manage && (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void (async () => {
                    setBusy('save');
                    setError(null);
                    try {
                      await call((api) =>
                        api.POST('/founder/support/macros', {
                          body: {
                            ...(draft.macroId ? { macroId: draft.macroId } : {}),
                            name: draft.name.trim(),
                            body: draft.body.trim(),
                            locale: 'pt-BR',
                            categoryId: draft.categoryId || null,
                            setStatus: (draft.setStatus || null) as 'resolved' | 'pending_customer' | null,
                          },
                        }),
                      );
                      overlay.closeAfterSave();
                    } catch (err) {
                      setError(err);
                    } finally {
                      setBusy(null);
                    }
                  })();
                }}
              >
                <h3 className="af-eyebrow">{draft.macroId ? draft.name : t('support.macros.new')}</h3>
                <Field label={t('support.macros.name')} required error={fieldError(t, error, 'name')}>
                  <TextInput value={draft.name} maxLength={120} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
                </Field>
                <Field label={t('support.macros.body')} required hint={t('support.macros.bodyHint')} error={fieldError(t, error, 'body')}>
                  <Textarea value={draft.body} rows={5} maxLength={10_000} onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))} />
                </Field>
                <div className="founder-fields">
                  <Field label={t('support.macros.setStatus')}>
                    <Select
                      value={draft.setStatus}
                      placeholder={t('support.macros.keepStatus')}
                      onValueChange={(v) => setDraft((d) => ({ ...d, setStatus: v }))}
                      options={[
                        { value: 'pending_customer', label: t('support.statusTeam.pending_customer') },
                        { value: 'resolved', label: t('support.status.resolved') },
                      ]}
                    />
                  </Field>
                  <Field label={t('support.new.category')} optional>
                    <Select value={draft.categoryId} placeholder="—" onValueChange={(v) => setDraft((d) => ({ ...d, categoryId: v }))} options={categories.map((c) => ({ value: c.id, label: c.name['pt-BR'] }))} />
                  </Field>
                </div>
                <div>
                  <Button type="submit" loading={busy === 'save'} disabled={draft.name.trim().length < 2 || !draft.body.trim()}>
                    {t('common.save')}
                  </Button>
                </div>
              </form>
            )}
            <ActionError error={error} />
          </div>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
