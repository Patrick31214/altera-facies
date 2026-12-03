import type { PillTone } from '@af/ui';
import type { MessageKey, TFunction } from '@/i18n';
import type { AnamnesisOverview, Patient } from './types';

export interface Chip {
  readonly key: string;
  readonly label: string;
  readonly tone: PillTone;
}

/** Anamnesis flags shown in the header: the "yes" label (a warning) and the "no" label (all clear). */
const FLAGS: readonly { flag: string; yes: MessageKey; no: MessageKey | null; tone: PillTone }[] = [
  { flag: 'allergies', yes: 'patients.chip.allergies', no: 'patients.chip.noAllergies', tone: 'warn' },
  { flag: 'anesthetic_allergy', yes: 'patients.chip.anestheticAllergy', no: null, tone: 'err' },
  { flag: 'anticoagulants', yes: 'patients.chip.anticoagulants', no: 'patients.chip.noAnticoagulants', tone: 'warn' },
  { flag: 'pregnant', yes: 'patients.chip.pregnant', no: 'patients.chip.notPregnant', tone: 'err' },
  { flag: 'neuromuscular', yes: 'patients.chip.neuromuscular', no: null, tone: 'err' },
  { flag: 'permanent_filler', yes: 'patients.chip.permanentFiller', no: null, tone: 'warn' },
  { flag: 'product_reaction', yes: 'patients.chip.productReaction', no: null, tone: 'warn' },
];

/**
 * The header chips of screen 4: what the completed anamnesis says (only answered questions make
 * a chip — an unanswered one is never shown as "no"), the active critical alerts, and whether the
 * LGPD consent for health data is on record.
 */
export function headerChips(t: TFunction, patient: Patient, anamnesis: AnamnesisOverview | null, consentsVisible: boolean): Chip[] {
  const chips: Chip[] = [];
  const flags = anamnesis?.current?.flags ?? null;
  if (anamnesis && !anamnesis.current) chips.push({ key: 'anamnesis', label: t('patients.chip.noAnamnesis'), tone: 'warn' });
  if (flags) {
    for (const f of FLAGS) {
      if (!(f.flag in flags)) continue;
      if (flags[f.flag]) chips.push({ key: f.flag, label: t(f.yes), tone: f.tone });
      else if (f.no) chips.push({ key: f.flag, label: t(f.no), tone: 'ok' });
    }
  }
  const manual = patient.alerts.filter((a) => a.active && a.source !== 'anamnesis' && (a.severity === 'critical' || a.severity === 'high'));
  for (const a of manual) chips.push({ key: a.id, label: a.description, tone: 'err' });
  if (!consentsVisible) return chips;
  const lgpd = patient.consents.some((c) => c.purpose === 'data_processing' && !c.revokedAt);
  chips.push({ key: 'lgpd', label: lgpd ? t('patients.chip.lgpdOk') : t('patients.chip.lgpdMissing'), tone: lgpd ? 'ok' : 'warn' });
  return chips;
}
