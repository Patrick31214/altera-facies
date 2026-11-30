'use client';

import { Button, Field, Select, TextInput, Textarea } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError } from '../../founder/shared';
import type { UploadedFile } from '../../network/useUpload';
import { AttachmentPicker } from '../AttachmentPicker';
import { PRIORITIES, type HelpCategory } from '../types';

/** The help page's query string, kept when an overlay closes (law 11). */
export function useHelpParent(): string {
  const sp = useSearchParams();
  const keep = new URLSearchParams();
  for (const k of ['q', 'tema']) {
    const v = sp.get(k);
    if (v) keep.set(k, v);
  }
  const s = keep.toString();
  return `/ajuda${s ? `?${s}` : ''}`;
}

/** "Abrir chamado" (/ajuda/novo). */
export function NewTicketOverlay({ mode, categories }: { mode: 'intercepted' | 'page'; categories: readonly HelpCategory[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const parent = useHelpParent();
  const [categoryId, setCategoryId] = useState<string>('');
  const [priority, setPriority] = useState<string>('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const formId = 'support-new-ticket';
  const valid = subject.trim().length >= 3 && body.trim().length >= 1;
  const cat = categories.find((c) => c.id === categoryId);

  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      title={t('support.new.title')}
      description={t('support.new.body')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" form={formId} loading={busy} disabled={!valid}>
                {t('support.new.submit')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <WithOverlay>
        {(overlay) => (
          <form
            id={formId}
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid) return;
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  const r = await call((api) =>
                    api.POST('/org/support/tickets', {
                      body: {
                        subject: subject.trim(),
                        body: body.trim(),
                        attachments: files.map((f) => ({ objectId: f.objectId })),
                        ...(categoryId ? { categoryId } : {}),
                        ...(priority ? { priority: priority as 'low' | 'normal' | 'high' | 'urgent' } : {}),
                      },
                    }),
                  );
                  overlay.closeAfterSave(t('support.new.created', { number: r.number }));
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <div className="founder-fields">
              <Field label={t('support.new.category')} optional error={fieldError(t, error, 'categoryId')}>
                <Select value={categoryId} placeholder="—" onValueChange={setCategoryId} options={categories.map((c) => ({ value: c.id, label: c.name }))} />
              </Field>
              <Field label={t('support.new.priority')} optional hint={cat ? t(`support.priority.${cat.defaultPriority}` as MessageKey) : undefined}>
                <Select value={priority} placeholder="—" onValueChange={setPriority} options={PRIORITIES.map((p) => ({ value: p, label: t(`support.priority.${p}` as MessageKey) }))} />
              </Field>
            </div>
            <Field label={t('support.new.subject')} required hint={t('support.new.subjectHint')} error={fieldError(t, error, 'subject')}>
              <TextInput value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
            </Field>
            <Field label={t('support.new.message')} required error={fieldError(t, error, 'body')}>
              <Textarea value={body} rows={6} maxLength={20_000} onChange={(e) => setBody(e.target.value)} />
            </Field>
            <Field label={t('support.attach.label')} optional>
              <AttachmentPicker files={files} onChange={setFiles} disabled={busy} />
            </Field>
            <ActionError error={error} />
          </form>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
