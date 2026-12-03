'use client';

import { Button, Modal } from '@af/ui';
import { useState } from 'react';
import { useApp } from '@/lib/app-context';
import { checklistLabel } from './checklistLabels';
import type { ChecklistRow } from './logic';
import type { ChecklistPhase } from './types';

/** Completing a session with required checklist items still open: they are listed and the person confirms. */
export function CompleteModal({
  open,
  onOpenChange,
  missing,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  missing: readonly (ChecklistRow & { phase: ChecklistPhase })[];
  onConfirm: () => Promise<void>;
}) {
  const { t } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      role="alertdialog"
      title={t('sessions.complete.title')}
      description={t('sessions.complete.description', { n: missing.length })}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('sessions.complete.back')}
          </Button>
          <Button
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } catch {
                // The failure is shown by the caller; the dialog stays open.
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('sessions.complete.confirm')}
          </Button>
        </>
      }
    >
      <ul className="session-missing">
        {missing.map((m) => (
          <li key={`${m.phase}:${m.key}`}>
            <span className="muted small">{t(`sessions.checklist.phase.${m.phase}`)}</span> {checklistLabel(t, m)}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
