'use client';

import { Button, Field, Select, Sheet } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useApp } from '@/lib/app-context';
import { useUrlParam } from '../studio/urlState';
import type { ApiPatientReconstruction } from './apiTypes';

/**
 * "Comparar sessões": chooses the two heads of the patient that Beauty Evolution compares (`?evolucao=escolher`).
 * The choice goes in the URL (`base`, `comparar`) and the Studio shows the later head with the heat map.
 */
export function EvolutionSheet({
  heads,
  current,
  label,
  hrefFor,
}: {
  readonly heads: readonly ApiPatientReconstruction[];
  readonly current: { base: ApiPatientReconstruction; compare: ApiPatientReconstruction } | null;
  readonly label: (r: ApiPatientReconstruction) => string;
  readonly hrefFor: (base: ApiPatientReconstruction, compare: ApiPatientReconstruction) => string;
}) {
  const { t } = useApp();
  const router = useRouter();
  const [param, , close] = useUrlParam('evolucao');
  const open = param !== null;
  return (
    <Sheet open={open} onOpenChange={(o) => !o && close()} title={t('face3dPages.evolution.chooseTitle')} description={t('face3dPages.evolution.chooseBody')}>
      {open && <Chooser heads={heads} current={current} label={label} onChoose={(b, c) => router.replace(hrefFor(b, c), { scroll: false })} onCancel={close} />}
    </Sheet>
  );
}

function Chooser({
  heads,
  current,
  label,
  onChoose,
  onCancel,
}: {
  readonly heads: readonly ApiPatientReconstruction[];
  readonly current: { base: ApiPatientReconstruction; compare: ApiPatientReconstruction } | null;
  readonly label: (r: ApiPatientReconstruction) => string;
  readonly onChoose: (base: ApiPatientReconstruction, compare: ApiPatientReconstruction) => void;
  readonly onCancel: () => void;
}) {
  const { t } = useApp();
  const sorted = [...heads].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const [baseId, setBaseId] = useState(current?.base.id ?? sorted[0]?.id ?? '');
  const [compareId, setCompareId] = useState(current?.compare.id ?? sorted[sorted.length - 1]?.id ?? '');
  const base = sorted.find((h) => h.id === baseId);
  const compare = sorted.find((h) => h.id === compareId);
  const same = baseId === compareId;
  const options = sorted.map((h) => ({ value: h.id, label: `${label(h)} · ${t(`face3d.source.${h.source}`)}` }));
  return (
    <form
      className="f3p-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (base && compare && !same) {
          // The earlier head is the baseline, whatever order they were picked in.
          const [b, c] = base.createdAt <= compare.createdAt ? [base, compare] : [compare, base];
          onChoose(b, c);
        }
      }}
    >
      <Field label={t('face3dPages.evolution.base')}>
        <Select value={baseId} onValueChange={setBaseId} options={options} />
      </Field>
      <Field label={t('face3dPages.evolution.compare')} error={same ? t('face3dPages.evolution.same') : undefined}>
        <Select value={compareId} onValueChange={setCompareId} options={options} />
      </Field>
      <p className="f3p-muted">{t('face3dPages.evolution.note')}</p>
      <div className="f3p-aside__actions">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={same || !base || !compare}>
          {t('face3dPages.evolution.show')}
        </Button>
      </div>
    </form>
  );
}
