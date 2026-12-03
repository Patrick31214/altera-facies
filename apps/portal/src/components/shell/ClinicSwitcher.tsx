'use client';

import { Avatar, Icon, Sheet } from '@af/ui';
import { Check } from '@af/ui/icons';
import type { ClinicLink } from '@/lib/patient';
import { fullLoad, rememberPatient, usePatient, usePortal } from '@/lib/portal';

/**
 * One person can be a patient of several clinics: this sheet (`?clinicas=1`) chooses which one
 * the portal shows. The choice is kept on this device; the page reloads with that clinic.
 */
export default function ClinicSwitcher({ clinics, onClose }: { clinics: readonly ClinicLink[]; onClose: () => void }) {
  const { t } = usePortal();
  const current = usePatient();
  const choose = (c: ClinicLink) => {
    if (c.patientId === current.patientId) return onClose();
    rememberPatient(c.patientId);
    // A full load: every section reads the chosen clinic from the start (home of that clinic).
    fullLoad('/');
  };
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()} title={t('shell.switchClinic')} closeLabel={t('common.close')}>
      <ul className="portal-list">
        {clinics.map((c) => (
          <li key={c.patientId}>
            <button type="button" className="portal-row" onClick={() => choose(c)} aria-current={c.patientId === current.patientId ? 'true' : undefined}>
              <Avatar name={c.clinic.name} size="md" />
              <span className="portal-row__text">
                <span className="portal-row__title">{c.clinic.name}</span>
                <span className="portal-row__meta">{c.organizationName}</span>
              </span>
              {c.patientId === current.patientId && <Icon icon={Check} label={t('shell.clinicOf', { clinic: c.clinic.name })} />}
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
