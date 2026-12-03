'use client';

import { Button, Icon, Modal, Pill, useToast } from '@af/ui';
import { Check } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useParamOverlay } from '@/lib/overlay';
import { errorText, usePatient, usePortal } from '@/lib/portal';

export type Confirmation = 'unconfirmed' | 'requested' | 'confirmed' | 'declined';

/**
 * Confirm an appointment, or tell the clinic you cannot come (asked first, in a modal with its
 * own URL: `?recusar=<id>`). The clinic sees the answer at once in its agenda.
 */
export function AppointmentResponse({ appointmentId, confirmation, compact = false }: { appointmentId: string; confirmation: Confirmation; compact?: boolean }) {
  const { t, call } = usePortal();
  const patient = usePatient();
  const router = useRouter();
  const toast = useToast();
  const decline = useParamOverlay('recusar');
  const [state, setState] = useState(confirmation);
  const [busy, setBusy] = useState<'confirmed' | 'declined' | null>(null);

  const respond = async (response: 'confirmed' | 'declined') => {
    setBusy(response);
    try {
      const out = await call((api, idem) =>
        api.POST('/portal/agenda/appointments/{appointmentId}/respond', { params: { path: { appointmentId } }, body: { patientId: patient.patientId, response }, headers: idem }),
      );
      setState(out.confirmation);
      if (response === 'declined') decline.close();
      toast.success(t(response === 'confirmed' ? 'appointments.confirmed' : 'appointments.declined'));
      router.refresh();
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(null);
    }
  };

  if (state === 'confirmed') {
    return (
      <Pill tone="ok" icon={<Icon icon={Check} size={14} />}>
        {t('appointments.confirmed')}
      </Pill>
    );
  }
  if (state === 'declined') return <Pill tone="warn">{t('appointments.declined')}</Pill>;

  return (
    <>
      <div className="row">
        <Button size="sm" loading={busy === 'confirmed'} onClick={() => void respond('confirmed')}>
          {t('appointments.confirm')}
        </Button>
        {!compact && (
          <Button size="sm" variant="quiet" onClick={() => decline.open(appointmentId)}>
            {t('appointments.decline')}
          </Button>
        )}
      </div>
      {decline.value === appointmentId && (
        <Modal
          open
          role="alertdialog"
          size="sm"
          onOpenChange={(open) => !open && decline.close()}
          title={t('appointments.declineTitle')}
          description={t('appointments.declineBody')}
          closeLabel={t('common.close')}
          footer={
            <div className="row row--end">
              <Button variant="ghost" onClick={decline.close}>
                {t('common.cancel')}
              </Button>
              <Button variant="danger" loading={busy === 'declined'} onClick={() => void respond('declined')}>
                {t('appointments.declineConfirm')}
              </Button>
            </div>
          }
        />
      )}
    </>
  );
}
