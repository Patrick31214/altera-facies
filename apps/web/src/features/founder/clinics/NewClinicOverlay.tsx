'use client';

import { Button, Field, Icon, IconButton, Select, TextInput } from '@af/ui';
import { Plus, Trash } from '@af/ui/icons';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError } from '../shared';
import { CopyField } from '../CopyField';
import { useCountryDetail, useCountryList } from '../../network/useCountries';

interface Unit {
  key: number;
  name: string;
  city: string;
  /** Subdivision key of the country (Build 4: every country's regions, e.g. 'SP'). */
  region: string;
}

/** "Nova clínica" (/founder/clinicas/nova): the organization, its units and the owner's invitation. */
export function NewClinicOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const { call } = useApi();
  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [country, setCountry] = useState('BR');
  const [taxType, setTaxType] = useState('br.cnpj');
  const [taxValue, setTaxValue] = useState('');
  const [units, setUnits] = useState<Unit[]>([{ key: 1, name: '', city: '', region: '' }]);
  const countries = useCountryList();
  const detail = useCountryDetail(country);
  const taxTypes = detail?.taxIdTypes.filter((x) => x.entity !== 'individual') ?? [];
  const regions = detail?.address.regions ?? [];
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
            countryCode: country,
            ...(taxValue.trim() ? { taxId: { type: taxType, value: taxValue.trim() } } : {}),
            clinics: units.map((u) => ({ name: u.name.trim(), ...(u.city.trim() ? { city: u.city.trim() } : {}), ...(u.region ? { region: u.region } : {}) })),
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
            <Field label={t('countries.field.country')} required error={fieldError(t, error, 'countryCode')}>
              <Select
                value={country}
                onValueChange={(v) => {
                  setCountry(v);
                  setTaxType(`${v.toLowerCase()}.tax_id`);
                  setTaxValue('');
                  setUnits((list) => list.map((u) => ({ ...u, region: '' })));
                }}
                options={(countries ?? [{ code: 'BR', name: 'Brasil' }]).map((c) => ({ value: c.code, label: c.name }))}
              />
            </Field>
            <Field label={t('countries.field.taxIdType')} optional error={fieldError(t, error, 'taxId.type')}>
              <Select
                value={taxTypes.some((x) => x.id === taxType) ? taxType : (taxTypes[0]?.id ?? '')}
                onValueChange={setTaxType}
                options={taxTypes.map((x) => ({ value: x.id, label: x.abbreviation }))}
              />
            </Field>
            <Field label={t('countries.field.taxIdValue')} optional error={fieldError(t, error, 'taxId.value', 'cnpj')}>
              <TextInput
                value={taxValue}
                maxLength={40}
                placeholder={country === 'BR' ? '00.000.000/0000-00' : undefined}
                onChange={(e) => {
                  setTaxValue(e.target.value);
                  if (!taxTypes.some((x) => x.id === taxType) && taxTypes[0]) setTaxType(taxTypes[0].id);
                }}
              />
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
                  <Field label={t('founder.clinics.state')} optional error={fieldError(t, error, `clinics.${i}.region`)}>
                    {regions.length ? (
                      <Select value={u.region} placeholder="—" onValueChange={(v) => setUnit(u.key, { region: v })} options={regions.map((r) => ({ value: r.key, label: r.key === r.name ? r.name : `${r.name} (${r.key})` }))} />
                    ) : (
                      <TextInput value={u.region} maxLength={120} onChange={(e) => setUnit(u.key, { region: e.target.value })} />
                    )}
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
                onClick={() => setUnits((list) => [...list, { key: Math.max(...list.map((x) => x.key)) + 1, name: '', city: '', region: '' }])}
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
