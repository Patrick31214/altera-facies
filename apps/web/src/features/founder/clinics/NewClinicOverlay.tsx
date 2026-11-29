'use client';

import { Button, Field, Icon, IconButton, Select, TextInput } from '@af/ui';
import { Plus, Trash } from '@phosphor-icons/react';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, CopyField, WithOverlay, fieldError } from '../shared';

const UF = ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'] as const;
type Uf = (typeof UF)[number];

interface Unit {
  key: number;
  name: string;
  city: string;
  state: Uf | '';
}

/** "Nova clínica" (/founder/clinicas/nova): the organization, its units and the owner's invitation. */
export function NewClinicOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const { call } = useApi();
  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [units, setUnits] = useState<Unit[]>([{ key: 1, name: '', city: '', state: '' }]);
  const [owner, setOwner] = useState({ displayName: '', email: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ organizationId: string; ownerInvitationLink: string } | null>(null);
  const formId = 'founder-new-clinic';
  const valid =
    name.trim().length >= 2 &&
    units.every((u) => u.name.trim().length >= 2) &&
    owner.displayName.trim().length >= 2 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner.email.trim());

  const setUnit = (key: number, patch: Partial<Unit>) => setUnits((list) => list.map((u) => (u.key === key ? { ...u, ...patch } : u)));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await call((api) =>
        api.POST('/founder/organizations', {
          body: {
            name: name.trim(),
            ...(legalName.trim() ? { legalName: legalName.trim() } : {}),
            ...(cnpj.trim() ? { cnpj: cnpj.trim() } : {}),
            clinics: units.map((u) => ({ name: u.name.trim(), ...(u.city.trim() ? { city: u.city.trim() } : {}), ...(u.state ? { state: u.state } : {}) })),
            owner: { displayName: owner.displayName.trim(), email: owner.email.trim() },
          },
        }),
      );
      setResult(res);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <RouteSheet
      mode={mode}
      parentHref="/founder/clinicas"
      size="lg"
      eyebrow={t('founder.clinics.title')}
      title={result ? t('founder.clinics.createdTitle', { name }) : t('founder.clinics.new')}
      description={result ? t('founder.clinics.createdBody') : t('founder.clinics.newBody')}
      footer={
        <WithOverlay>
          {(overlay) =>
            result ? (
              <>
                <Button variant="ghost" href={`/founder/clinicas/${result.organizationId}`}>
                  {t('founder.clinics.openClinic')}
                </Button>
                <Button onClick={() => overlay.closeAfterSave(t('founder.clinics.created'))}>{t('founder.done')}</Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={() => overlay.close()}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" form={formId} loading={busy} disabled={!valid}>
                  {t('founder.clinics.create')}
                </Button>
              </>
            )
          }
        </WithOverlay>
      }
    >
      {result ? (
        <div className="stack">
          <CopyField label={t('founder.clinics.ownerLink')} value={result.ownerInvitationLink} />
          <p className="muted small">{t('founder.clinics.ownerLinkHint', { email: owner.email.trim() })}</p>
        </div>
      ) : (
        <form
          id={formId}
          className="founder-editor"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) void submit();
          }}
        >
          <div className="founder-fields founder-fields--wide">
            <Field label={t('founder.clinics.name')} required error={fieldError(t, error, 'name')}>
              <TextInput value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t('founder.clinics.legalName')} optional error={fieldError(t, error, 'legalName')}>
              <TextInput value={legalName} maxLength={200} onChange={(e) => setLegalName(e.target.value)} />
            </Field>
            <Field label={t('founder.clinics.cnpj')} optional error={fieldError(t, error, 'cnpj')}>
              <TextInput value={cnpj} maxLength={30} inputMode="numeric" placeholder="00.000.000/0000-00" onChange={(e) => setCnpj(e.target.value)} />
            </Field>
          </div>

          <section className="founder-section" aria-labelledby="founder-units-h">
            <h3 id="founder-units-h" className="af-eyebrow">
              {t('founder.clinics.units')}
            </h3>
            <div className="founder-units">
              {units.map((u, i) => (
                <div key={u.key} className="founder-unit-row">
                  <Field label={t('founder.clinics.unitName', { n: i + 1 })} required error={fieldError(t, error, `clinics.${i}.name`)}>
                    <TextInput value={u.name} maxLength={200} onChange={(e) => setUnit(u.key, { name: e.target.value })} />
                  </Field>
                  <Field label={t('founder.clinics.city')} optional>
                    <TextInput value={u.city} maxLength={100} onChange={(e) => setUnit(u.key, { city: e.target.value })} />
                  </Field>
                  <Field label={t('founder.clinics.state')} optional error={fieldError(t, error, `clinics.${i}.state`)}>
                    <Select value={u.state} placeholder="—" onValueChange={(v) => setUnit(u.key, { state: v })} options={UF.map((s) => ({ value: s, label: s }))} />
                  </Field>
                  <IconButton
                    icon={<Icon icon={Trash} />}
                    aria-label={t('founder.clinics.removeUnit', { n: i + 1 })}
                    disabled={units.length === 1}
                    onClick={() => setUnits((list) => list.filter((x) => x.key !== u.key))}
                  />
                </div>
              ))}
            </div>
            <div>
              <Button
                variant="ghost"
                size="sm"
                leadingIcon={<Icon icon={Plus} />}
                disabled={units.length >= 50}
                onClick={() => setUnits((list) => [...list, { key: Math.max(...list.map((x) => x.key)) + 1, name: '', city: '', state: '' }])}
              >
                {t('founder.clinics.addUnit')}
              </Button>
            </div>
          </section>

          <section className="founder-section" aria-labelledby="founder-owner-h">
            <h3 id="founder-owner-h" className="af-eyebrow">
              {t('founder.clinics.owner')}
            </h3>
            <div className="founder-fields founder-fields--wide">
              <Field label={t('founder.clinics.ownerName')} required error={fieldError(t, error, 'owner.displayName')}>
                <TextInput value={owner.displayName} maxLength={120} autoComplete="off" onChange={(e) => setOwner((s) => ({ ...s, displayName: e.target.value }))} />
              </Field>
              <Field label={t('founder.clinics.ownerEmail')} required error={fieldError(t, error, 'owner.email')}>
                <TextInput type="email" value={owner.email} maxLength={320} autoComplete="off" onChange={(e) => setOwner((s) => ({ ...s, email: e.target.value }))} />
              </Field>
            </div>
            <p className="muted small">{t('founder.clinics.ownerHint')}</p>
          </section>
          <ActionError error={error} />
        </form>
      )}
    </RouteSheet>
  );
}
