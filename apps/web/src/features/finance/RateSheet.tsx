'use client';

import { ApiError } from '@af/sdk';
import { Button, DatePicker, Field, MoneyInput, Pill, RadioCardGroup, Select, Skeleton, Textarea } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import { fieldMessage } from './fields';
import { currencyOptions, day } from './format';
import type { Rate } from './types';
import { carriedQuery, todayIn } from './url';

const DEFAULT = '__default__';
type Kind = Rate['kind'];
type Subject = { id: string; name: string };

/** A rate for the same unit, kind, person or room and date already exists (only one per day). */
const isRateClash = (e: unknown) => e instanceof ApiError && e.code === 'already_exists' && e.details.resource === 'finance_rate';

/**
 * An hourly cost (sheet over /financeiro/configuracoes, its own URL): what one hour of a
 * professional or a room costs a unit, from a date — the unit default or one person or room.
 * Costs per procedure use the rate in force on the session's day. A later rate replaces an earlier
 * one from its date; archiving keeps it (law 3) and can be restored from the archived list.
 */
export function RateSheet({ mode, rateId }: { mode: 'intercepted' | 'page'; rateId: string | null }) {
  const { t } = useApp();
  const params = useSearchParams();
  const back = new URLSearchParams(carriedQuery(params).slice(1));
  back.set('secao', 'custos-hora');
  return (
    <RouteSheet mode={mode} parentHref={`/financeiro/configuracoes?${back.toString()}`} title={rateId ? t('finance.rates.editTitle') : t('finance.rates.new')} eyebrow={t('finance.rates.title')}>
      <RateBody rateId={rateId} allUnits={params.get('unidades') === 'todas'} />
    </RouteSheet>
  );
}

function RateBody({ rateId, allUnits }: { rateId: string | null; allUnits: boolean }) {
  const { t, can, locale, session, selection } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const today = todayIn(session?.user.timeZone ?? 'America/Sao_Paulo');
  const units = session?.memberships.find((m) => m.organizationId === selection.orgId)?.clinics ?? [];
  const au = allUnits ? { allUnits: 'true' as const } : {};
  const [rate, setRate] = useState<Rate | null>(null);
  const [orgCurrency, setOrgCurrency] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [clinicId, setClinicId] = useState<string | null>(selection.clinicId ?? units[0]?.id ?? null);
  const [kind, setKind] = useState<Kind>('professional');
  const [subjectId, setSubjectId] = useState<string>(DEFAULT);
  const [loadedSubjects, setLoadedSubjects] = useState<{ clinicId: string; professional: Subject[]; room: Subject[] } | null>(null);
  const [cost, setCost] = useState<number | null>(null);
  const [currency, setCurrency] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState<string | null>(today);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [archiving, setArchiving] = useState(false);
  const canPickSubject = !!clinicId && !!selection.orgId && can('agenda.appointment.read', { kind: 'clinic', orgId: selection.orgId, clinicId });

  useEffect(() => {
    let live = true;
    call((api) => api.GET('/finance/rates', { params: { query: au } }))
      .then(async (list) => {
        let found = rateId ? (list.items.find((r) => r.id === rateId) ?? null) : null;
        if (rateId && !found) {
          const archived = await call((api) => api.GET('/finance/rates', { params: { query: { ...au, archived: 'true' } } }));
          found = archived.items.find((r) => r.id === rateId) ?? null;
          if (!found) throw new Error('not_found');
        }
        if (!live) return;
        setOrgCurrency(list.currency);
        if (found) {
          setRate(found);
          setCost(found.hourlyCostCents);
          setCurrency(found.currency);
          setNotes(found.notes ?? '');
        } else setCurrency(list.currency);
      })
      .catch((e: unknown) => live && setLoadError(e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per rate
  }, [rateId]);

  useEffect(() => {
    if (rateId || !clinicId || !canPickSubject) return;
    let live = true;
    call((api) => api.GET('/agenda/clinics/{clinicId}/resources', { params: { path: { clinicId } } })).then(
      (r) => {
        if (!live) return;
        setLoadedSubjects({
          clinicId,
          professional: r.professionals.filter((p) => !p.archived).map((p) => ({ id: p.userId, name: p.name })),
          room: r.rooms.filter((x) => !x.archived).map((x) => ({ id: x.id, name: x.name })),
        });
      },
      () => live && setLoadedSubjects({ clinicId, professional: [], room: [] }),
    );
    return () => {
      live = false;
    };
  }, [call, clinicId, rateId, canPickSubject]);

  if (loadError) return loadError instanceof Error && loadError.message === 'not_found' ? <p>{t('finance.err.notFound')}</p> : <ActionError error={loadError} />;
  if (orgCurrency === null) return <Skeleton height={280} />;
  const target = rate ? rate.clinicId : clinicId;
  const manage = !!target && !!selection.orgId && can('finance.settings.manage', { kind: 'clinic', orgId: selection.orgId, clinicId: target });
  const editable = manage && !rate?.archived;
  const valid = cost !== null && cost >= 0 && /^[A-Z]{3}$/.test(currency) && (rate !== null || (!!clinicId && !!effectiveFrom));

  const save = async () => {
    if (!valid || cost === null) return;
    setBusy(true);
    setError(null);
    try {
      if (rate) await call((api) => api.PATCH('/finance/rates/{rateId}', { params: { path: { rateId: rate.id } }, body: { hourlyCostCents: cost, currency, notes: notes.trim() || null, ...au } }));
      else
        await call((api) =>
          api.POST('/finance/rates', {
            body: { clinicId: clinicId ?? undefined, kind, subjectId: subjectId === DEFAULT ? null : subjectId, hourlyCostCents: cost, currency, effectiveFrom: effectiveFrom ?? today, notes: notes.trim() || null, ...au },
          }),
        );
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const subjects = canPickSubject && loadedSubjects && loadedSubjects.clinicId === clinicId ? loadedSubjects : null;
  const options = subjects?.[kind] ?? [];
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (editable) void save();
      }}
    >
      {rate ? (
        <>
          <p className="fin-suggestion__name">
            {rate.subjectName ?? t(rate.kind === 'professional' ? 'finance.rates.defaultProfessional' : 'finance.rates.defaultRoom')}{' '}
            <Pill size="sm" tone="line">
              {t(rate.kind === 'professional' ? 'finance.rates.professional' : 'finance.rates.room')}
            </Pill>
          </p>
          <p className="muted small">{t('finance.rates.summary', { unit: rate.clinicName, date: day(rate.effectiveFrom, locale, true) })}</p>
          {rate.archived && <Pill tone="neutral">{t('finance.rates.archivedBecause', { reason: rate.deletionReason ?? '—' })}</Pill>}
        </>
      ) : (
        <>
          {units.length > 1 && (
            <Field label={t('finance.rates.unit')} required error={fieldMessage(t, error, 'clinicId')}>
              <Select
                value={clinicId ?? ''}
                onValueChange={(v) => {
                  setClinicId(v);
                  setSubjectId(DEFAULT);
                }}
                options={units.map((u) => ({ value: u.id, label: u.name }))}
              />
            </Field>
          )}
          <Field label={t('finance.rates.kind')}>
            <RadioCardGroup<Kind>
              value={kind}
              columns={2}
              onValueChange={(v) => {
                setKind(v);
                setSubjectId(DEFAULT);
              }}
              options={[
                { value: 'professional', title: t('finance.rates.professional'), description: t('finance.rates.professionalHint') },
                { value: 'room', title: t('finance.rates.room'), description: t('finance.rates.roomHint') },
              ]}
            />
          </Field>
          <Field label={t('finance.rates.subject')} hint={canPickSubject ? t('finance.rates.subjectHint') : t('finance.rates.subjectNeedsAgenda')} error={fieldMessage(t, error, 'subjectId')}>
            <Select
              value={subjectId}
              disabled={!canPickSubject}
              onValueChange={setSubjectId}
              options={[{ value: DEFAULT, label: t(kind === 'professional' ? 'finance.rates.defaultProfessional' : 'finance.rates.defaultRoom') }, ...options.map((o) => ({ value: o.id, label: o.name }))]}
            />
          </Field>
          <Field label={t('finance.rates.effectiveFrom')} required hint={t('finance.rates.effectiveFromHint')} error={isRateClash(error) ? t('finance.rates.clash') : fieldMessage(t, error, 'effectiveFrom')}>
            <DatePicker value={effectiveFrom} onValueChange={setEffectiveFrom} />
          </Field>
        </>
      )}
      <div className="fin-row2">
        <Field label={t('finance.rates.hourly')} required error={fieldMessage(t, error, 'hourlyCostCents')}>
          <MoneyInput value={cost} currency={currency || orgCurrency} onValueChange={setCost} disabled={!editable} />
        </Field>
        <Field label={t('finance.expense.currency')} required error={fieldMessage(t, error, 'currency')}>
          <Select value={currency} disabled={!editable} onValueChange={setCurrency} options={currencyOptions(locale, [orgCurrency, rate?.currency ?? ''])} />
        </Field>
      </div>
      <Field label={t('finance.expense.notes')} optional>
        <Textarea autoGrow value={notes} maxLength={500} disabled={!editable} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {!isRateClash(error) && <ActionError error={error} />}
      {editable && (
        <div className="fin-actions">
          {rate && (
            <Button type="button" variant="quiet" onClick={() => setArchiving(true)}>
              {t('finance.rates.archive')}
            </Button>
          )}
          <Button type="submit" loading={busy} disabled={!valid}>
            {t('common.save')}
          </Button>
        </div>
      )}
      <ReasonModal
        open={archiving}
        onOpenChange={setArchiving}
        danger
        title={t('finance.rates.archiveTitle')}
        description={t('finance.rates.archiveBody')}
        confirmLabel={t('finance.rates.archive')}
        onConfirm={async (reason) => {
          if (!rate) return;
          await call((api) => api.POST('/finance/rates/{rateId}/archive', { params: { path: { rateId: rate.id } }, body: { reason, ...au } }));
          overlay.closeAfterSave();
        }}
      />
    </form>
  );
}
