'use client';

import { Button } from '@af/ui';
import { useOverlay } from '@/components/overlay/RouteOverlay';
import { useT } from '@/lib/app-context';

/** Footer of an overlay form: "Cancelar" closes, the main button submits the form by id. */
export function OverlayFooter({
  formId,
  busy,
  disabled,
  submitLabel,
  hideSubmit = false,
}: {
  formId: string;
  busy: boolean;
  disabled?: boolean;
  submitLabel?: string;
  hideSubmit?: boolean;
}) {
  const t = useT();
  const overlay = useOverlay();
  return (
    <>
      <Button variant="ghost" onClick={() => overlay.close()} disabled={busy}>
        {hideSubmit ? t('common.close') : t('common.cancel')}
      </Button>
      {!hideSubmit && (
        <Button type="submit" form={formId} loading={busy} disabled={disabled}>
          {submitLabel ?? t('common.save')}
        </Button>
      )}
    </>
  );
}
