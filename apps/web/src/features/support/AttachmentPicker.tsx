'use client';

import { Button } from '@af/ui';
import { useId, useRef, useState } from 'react';
import { useApp } from '@/lib/app-context';
import { useUpload, type UploadedFile } from '../network/useUpload';
import { useBytes } from './parts';

/** Limits of the `support_attachment` file kind (the server enforces them; this only explains). */
export const SUPPORT_ATTACHMENT = {
  kind: 'support_attachment',
  maxBytes: 25 * 1024 * 1024,
  max: 10,
  accept: 'application/pdf,image/jpeg,image/png,image/webp,image/avif,text/plain',
} as const;

/** Picks files and uploads each one to the platform's storage before the message is sent. */
export function AttachmentPicker({ files, onChange, disabled = false }: { files: readonly UploadedFile[]; onChange: (files: UploadedFile[]) => void; disabled?: boolean }) {
  const { t } = useApp();
  const bytes = useBytes();
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const { state, upload, abort } = useUpload(SUPPORT_ATTACHMENT.kind);
  const [problem, setProblem] = useState<string | null>(null);
  const uploading = state.status === 'uploading';

  const pick = async (list: FileList | null) => {
    setProblem(null);
    let next = [...files];
    for (const file of Array.from(list ?? [])) {
      if (next.length >= SUPPORT_ATTACHMENT.max) {
        setProblem(t('support.attach.tooMany', { n: SUPPORT_ATTACHMENT.max }));
        break;
      }
      if (file.size > SUPPORT_ATTACHMENT.maxBytes) {
        setProblem(t('support.attach.tooLarge', { name: file.name, max: bytes(SUPPORT_ATTACHMENT.maxBytes) }));
        continue;
      }
      const done = await upload(file);
      if (!done) break;
      next = [...next, done];
      onChange(next);
    }
    if (input.current) input.current.value = '';
  };

  return (
    <div className="sp-picker">
      <input ref={input} type="file" multiple accept={SUPPORT_ATTACHMENT.accept} className="visually-hidden" tabIndex={-1} aria-hidden onChange={(e) => void pick(e.target.files)} />
      <div className="sp-row">
        <Button type="button" size="sm" variant="ghost" disabled={disabled || uploading || files.length >= SUPPORT_ATTACHMENT.max} aria-describedby={hintId} onClick={() => input.current?.click()}>
          {t('support.attach.add')}
        </Button>
        <span id={hintId} className="muted small">
          {t('support.attach.hint', { max: bytes(SUPPORT_ATTACHMENT.maxBytes) })}
        </span>
      </div>
      {uploading && (
        <div className="sp-row" aria-live="polite">
          <progress max={1} value={state.progress} aria-label={t('support.attach.uploading', { name: state.name })} />
          <span className="small">{t('support.attach.uploading', { name: state.name })}</span>
          <Button type="button" size="sm" variant="quiet" onClick={abort}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
      {state.status === 'error' && (
        <p className="small sp-picker__error" role="alert">
          {t('support.attach.failed', { name: state.name })}
        </p>
      )}
      {problem && (
        <p className="small sp-picker__error" role="alert">
          {problem}
        </p>
      )}
      {files.length > 0 && (
        <ul className="sp-attachments" aria-label={t('support.attach.chosen')}>
          {files.map((f) => (
            <li key={f.objectId} className="sp-attachment">
              <span>{f.name}</span>
              <span className="muted small">{bytes(f.size)}</span>
              <Button type="button" size="sm" variant="quiet" aria-label={t('support.attach.remove', { name: f.name })} onClick={() => onChange(files.filter((x) => x.objectId !== f.objectId))}>
                ×
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
