'use client';

import { Button, Field, Modal, Textarea } from '@af/ui';
import { useState, type ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import { fieldError, ActionError } from './shared';

/**
 * Confirmation with a required reason (law 16: recorded in the audit log). Used for delete,
 * pause, suspend, cancel and the kill switch.
 */
export function ReasonModal({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  danger = false,
  note,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  note?: ReactNode;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const { t } = useApp();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = reason.trim().length >= 3;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      setReason('');
      onOpenChange(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setError(null);
          setReason('');
        }
        onOpenChange(o);
      }}
      size="sm"
      role={danger ? 'alertdialog' : 'dialog'}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={busy} disabled={!valid} onClick={() => void submit()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t('common.reason')} hint={t('common.reasonHint')} required error={fieldError(t, error, 'reason')}>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} />
        </Field>
        {note && <p className="muted small">{note}</p>}
        <ActionError error={error} />
      </form>
    </Modal>
  );
}
