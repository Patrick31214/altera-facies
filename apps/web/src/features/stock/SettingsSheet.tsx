'use client';

import { Button, Checkbox, Field, NumberInput, Select, Skeleton, TextInput, useToast } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { failure, fieldMessage, hasFieldErrors } from './errors';
import { parentOf, type Settings } from './types';
import './stock.css';

const EXPIRY_CHOICES = [7, 15, 30, 60, 90, 120, 180] as const;

/**
 * Stock settings of the unit (sheet over /estoque, `/estoque/configuracoes`): the named person
 * responsible for hyaluronidase and how fast an unanswered alert escalates, expiry alert
 * thresholds, the forecast parameters of suggestions, and the unit's stock locations.
 */
export function SettingsSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(params)}
      size="md"
      title={t('stock.settings.title')}
      description={t('stock.settings.description')}
    >
      <SettingsForm />
    </RouteSheet>
  );
}

type Form = {
  guardianId: string;
  escalationMinutes: number | null;
  expiryAlertDays: number[];
  forecastWindowDays: number | null;
  safetyDays: number | null;
  reviewDays: number | null;
  defaultLeadTimeDays: number | null;
};

const formOf = (s: Settings): Form => ({
  guardianId: s.hyaluronidaseGuardian?.id ?? '',
  escalationMinutes: s.escalationMinutes,
  expiryAlertDays: s.expiryAlertDays,
  forecastWindowDays: s.forecastWindowDays,
  safetyDays: s.safetyDays,
  reviewDays: s.reviewDays,
  defaultLeadTimeDays: s.defaultLeadTimeDays,
});

function SettingsForm() {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    call((api) => api.GET('/stock/settings')).then(
      (s) => {
        if (!live) return;
        setSettings(s);
        setForm(formOf(s));
      },
      () => overlay.close(),
    );
    return () => {
      live = false;
    };
  }, [call, overlay]);
  if (!settings || !form) return <Skeleton height={420} />;
  const manage = can('stock.settings.manage');
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v });
  const valid =
    form.expiryAlertDays.length > 0 &&
    [
      form.escalationMinutes,
      form.forecastWindowDays,
      form.safetyDays,
      form.reviewDays,
      form.defaultLeadTimeDays,
    ].every((v) => v !== null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.PATCH('/stock/settings', {
          body: {
            hyaluronidaseGuardianId: form.guardianId || null,
            escalationMinutes: form.escalationMinutes!,
            expiryAlertDays: [...form.expiryAlertDays].sort((a, b) => a - b),
            forecastWindowDays: form.forecastWindowDays!,
            safetyDays: form.safetyDays!,
            reviewDays: form.reviewDays!,
            defaultLeadTimeDays: form.defaultLeadTimeDays!,
          },
        }),
      );
      overlay.closeAfterSave();
    } catch (err) {
      setError(err);
      if (!hasFieldErrors(err)) toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stock-sheet">
      <form className="stock-form" onSubmit={(e) => void submit(e)} noValidate>
        <fieldset className="stock-fieldset" disabled={!manage}>
          <legend>{t('stock.settings.hyaluronidase')}</legend>
          <p className="small muted">{t('stock.settings.hyaluronidaseHint')}</p>
          <Field
            label={t('stock.settings.guardian')}
            hint={t('stock.settings.guardianHint')}
            error={fieldMessage(t, error, 'hyaluronidaseGuardianId')}
          >
            <Select
              value={form.guardianId}
              placeholder={t('stock.settings.noGuardian')}
              onValueChange={(v) => set('guardianId', v)}
              options={[
                { value: '', label: t('stock.settings.noGuardian') },
                ...settings.candidates.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          </Field>
          <Field
            label={t('stock.settings.escalation')}
            hint={t('stock.settings.escalationHint')}
            error={fieldMessage(t, error, 'escalationMinutes')}
          >
            <NumberInput
              value={form.escalationMinutes}
              onValueChange={(v) => set('escalationMinutes', v)}
              min={5}
              max={1440}
              unit="min"
            />
          </Field>
        </fieldset>
        <fieldset className="stock-fieldset" disabled={!manage}>
          <legend>{t('stock.settings.expiry')}</legend>
          <p className="small muted">{t('stock.settings.expiryHint')}</p>
          <div className="stock-checks">
            {EXPIRY_CHOICES.map((d) => (
              <Checkbox
                key={d}
                checked={form.expiryAlertDays.includes(d)}
                disabled={!manage || (!form.expiryAlertDays.includes(d) && form.expiryAlertDays.length >= 6)}
                onCheckedChange={(on) =>
                  set(
                    'expiryAlertDays',
                    on ? [...form.expiryAlertDays, d] : form.expiryAlertDays.filter((x) => x !== d),
                  )
                }
                label={t('stock.filter.withinDays', { n: d })}
              />
            ))}
          </div>
          {form.expiryAlertDays.length === 0 && (
            <p className="small stock-bad">{t('stock.settings.expiryRequired')}</p>
          )}
        </fieldset>
        <fieldset className="stock-fieldset" disabled={!manage}>
          <legend>{t('stock.settings.forecast')}</legend>
          <div className="stock-form__row">
            <Field label={t('stock.settings.window')} hint={t('stock.settings.windowHint')}>
              <NumberInput
                value={form.forecastWindowDays}
                onValueChange={(v) => set('forecastWindowDays', v)}
                min={14}
                max={365}
                unit={t('purchasing.supplier.daysUnit')}
              />
            </Field>
            <Field label={t('stock.settings.safety')} hint={t('stock.settings.safetyHint')}>
              <NumberInput
                value={form.safetyDays}
                onValueChange={(v) => set('safetyDays', v)}
                min={0}
                max={90}
                unit={t('purchasing.supplier.daysUnit')}
              />
            </Field>
            <Field label={t('stock.settings.review')} hint={t('stock.settings.reviewHint')}>
              <NumberInput
                value={form.reviewDays}
                onValueChange={(v) => set('reviewDays', v)}
                min={7}
                max={180}
                unit={t('purchasing.supplier.daysUnit')}
              />
            </Field>
            <Field label={t('stock.settings.leadTime')} hint={t('stock.settings.leadTimeHint')}>
              <NumberInput
                value={form.defaultLeadTimeDays}
                onValueChange={(v) => set('defaultLeadTimeDays', v)}
                min={0}
                max={365}
                unit={t('purchasing.supplier.daysUnit')}
              />
            </Field>
          </div>
        </fieldset>
        {manage && (
          <div className="stock-form__actions">
            <Button type="button" variant="ghost" onClick={() => overlay.close()}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={busy} disabled={!valid}>
              {t('common.save')}
            </Button>
          </div>
        )}
      </form>
      {can('stock.lot.read') && <Locations />}
    </div>
  );
}

type Location = { id: string; name: string; refrigerated: boolean; archivedReason: string | null };

/** The unit's stock locations (a refrigerator, a cabinet); archiving needs a reason and an empty location; an archived one can be restored. */
function Locations() {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const manage = can('stock.location.manage');
  const [lists, setLists] = useState<{ items: Location[]; archived: Location[] } | null>(null);
  const [name, setName] = useState('');
  const [refrigerated, setRefrigerated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [archiving, setArchiving] = useState<string | null>(null);
  const fetchLists = useCallback(async () => {
    const [live, archived] = await Promise.all([
      call((api) => api.GET('/stock/locations')),
      // Archived locations are listed only to whoever can restore them.
      manage
        ? call((api) => api.GET('/stock/locations', { params: { query: { archived: true } } }))
        : Promise.resolve({ items: [] }),
    ]);
    return { items: live.items, archived: archived.items };
  }, [call, manage]);
  const load = useCallback(() => fetchLists().then(setLists), [fetchLists]);
  useEffect(() => {
    let live = true;
    fetchLists().then(
      (r) => live && setLists(r),
      () => live && setLists({ items: [], archived: [] }),
    );
    return () => {
      live = false;
    };
  }, [fetchLists]);
  const restore = async (locationId: string) => {
    try {
      await call((api) =>
        api.POST('/stock/locations/{locationId}/restore', { params: { path: { locationId } }, body: {} }),
      );
      toast.success(t('common.saved'));
      await load();
    } catch (err) {
      toast.error(failure(t, err));
    }
  };
  const add = async () => {
    setBusy(true);
    try {
      await call((api) => api.POST('/stock/locations', { body: { name: name.trim(), refrigerated } }));
      setName('');
      setRefrigerated(false);
      toast.success(t('common.saved'));
      await load();
    } catch (err) {
      toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };
  if (!lists) return null;
  const { items, archived } = lists;
  return (
    <section className="stock-subsection" aria-labelledby="stock-locations">
      <h3 id="stock-locations" className="stock-subtitle">
        {t('stock.locations.title')}
      </h3>
      <p className="small muted">{t('stock.locations.hint')}</p>
      {items.length === 0 ? (
        <p className="small muted">{t('stock.locations.empty')}</p>
      ) : (
        <ul className="stock-list">
          {items.map((l) => (
            <li key={l.id}>
              <span>{l.name}</span>
              {l.refrigerated && <span className="small muted">{t('stock.locations.refrigerated')}</span>}
              {manage && (
                <Button size="sm" variant="quiet" onClick={() => setArchiving(l.id)}>
                  {t('stock.locations.archive')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {archived.length > 0 && (
        <details className="stock-removed">
          <summary className="small">{t('stock.locations.archived', { n: archived.length })}</summary>
          <ul className="stock-list">
            {archived.map((l) => (
              <li key={l.id}>
                <span>{l.name}</span>
                {l.archivedReason && <span className="small muted">{l.archivedReason}</span>}
                <Button size="sm" variant="ghost" onClick={() => void restore(l.id)}>
                  {t('common.restore')}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {manage && (
        <div className="stock-line">
          <Field label={t('stock.locations.name')}>
            <TextInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              autoComplete="off"
            />
          </Field>
          <Checkbox
            checked={refrigerated}
            onCheckedChange={setRefrigerated}
            label={t('stock.locations.refrigerated')}
          />
          <Button size="sm" variant="ghost" loading={busy} disabled={!name.trim()} onClick={() => void add()}>
            {t('stock.locations.add')}
          </Button>
        </div>
      )}
      <ReasonModal
        open={archiving !== null}
        onOpenChange={(o) => !o && setArchiving(null)}
        title={t('stock.locations.archiveTitle')}
        description={t('stock.locations.archiveDescription')}
        confirmLabel={t('stock.locations.archive')}
        danger
        onConfirm={async (reason) => {
          const locationId = archiving!;
          await call((api) =>
            api.POST('/stock/locations/{locationId}/archive', {
              params: { path: { locationId } },
              body: { reason },
            }),
          );
          setArchiving(null);
          toast.success(t('common.saved'));
          await load();
        }}
      />
    </section>
  );
}
