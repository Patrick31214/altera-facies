'use client';

import {
  Button,
  Checkbox,
  Field,
  Icon,
  IconButton,
  NumberInput,
  Select,
  Skeleton,
  TextInput,
  useToast,
} from '@af/ui';
import { X } from '@af/ui/icons';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { errorText, fieldText, P } from './shared';
import { PROCEDURE_CATEGORIES, type ProcedureCategory } from './types';
import './marketing.css';

interface Settings {
  categoryIntervals: Partial<Record<ProcedureCategory, number>>;
  procedureIntervals: Record<string, number>;
  sendDays: number[];
  sendFrom: string;
  sendUntil: string;
  ratePerMinute: number;
  frequencyCapDays: number;
  attributionDays: number;
  updatedAt: string | null;
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/**
 * Marketing settings of the organization (sheet over the page it was opened from): when each kind of
 * procedure is due again (the maintenance insight and filter), the hours and days campaigns may be
 * sent (quiet hours outside them, in each unit's time zone), the pace, how often one patient may be
 * contacted and how long a booking counts as a campaign result.
 */
export function SettingsSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/marketing"
      size="md"
      title={t('marketing.settings.title')}
      eyebrow={t('marketing.title')}
    >
      <SettingsBody />
    </RouteSheet>
  );
}

function SettingsBody() {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const overlay = useOverlay();
  const [s, setS] = useState<Settings | null>(null);
  const [procedures, setProcedures] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const editable = can(P.settings);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });

  useEffect(() => {
    call((api) => api.GET('/marketing/settings')).then(setS, (e: unknown) => toast.error(errorText(t, e)));
    call((api) => api.GET('/procedures', { params: { query: {} } })).then(
      (r) => setProcedures(r.items.filter((x) => x.active).map((x) => ({ id: x.id, name: x.name }))),
      () => setProcedures([]),
    );
  }, [call, t, toast]);

  if (!s) return <Skeleton height={360} />;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });
  const overrides = Object.entries(s.procedureIntervals);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const categoryIntervals = Object.fromEntries(
        Object.entries(s.categoryIntervals).filter(([, v]) => typeof v === 'number'),
      ) as Settings['categoryIntervals'];
      await call((api) =>
        api.PUT('/marketing/settings', {
          body: {
            categoryIntervals,
            procedureIntervals: s.procedureIntervals,
            sendDays: s.sendDays,
            sendFrom: s.sendFrom,
            sendUntil: s.sendUntil,
            ratePerMinute: s.ratePerMinute,
            frequencyCapDays: s.frequencyCapDays,
            attributionDays: s.attributionDays,
          },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
      toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mkt-form">
      <fieldset className="mkt-fieldset">
        <legend>{t('marketing.settings.intervals')}</legend>
        <p className="mkt-muted">{t('marketing.settings.intervalsHint')}</p>
        <div className="mkt-two">
          {PROCEDURE_CATEGORIES.map((c) => (
            <Field
              key={c}
              label={t(`marketing.category.${c}` as MessageKey)}
              optional
              error={fieldText(t, error, `categoryIntervals.${c}`)}
            >
              <NumberInput
                value={s.categoryIntervals[c] ?? null}
                min={7}
                max={1095}
                decimals={0}
                unit={t('marketing.unit.daysShort')}
                readOnly={!editable}
                onValueChange={(v) =>
                  set('categoryIntervals', { ...s.categoryIntervals, [c]: v ?? undefined })
                }
              />
            </Field>
          ))}
        </div>
      </fieldset>

      {(overrides.length > 0 || (editable && procedures.length > 0)) && (
        <fieldset className="mkt-fieldset">
          <legend>{t('marketing.settings.procedureIntervals')}</legend>
          {overrides.map(([id, days]) => (
            <div key={id} className="mkt-actions">
              <Field
                label={procedures.find((p) => p.id === id)?.name ?? t('marketing.filter.unknownProcedure')}
              >
                <NumberInput
                  value={days}
                  min={7}
                  max={1095}
                  decimals={0}
                  unit={t('marketing.unit.daysShort')}
                  readOnly={!editable}
                  onValueChange={(v) => set('procedureIntervals', { ...s.procedureIntervals, [id]: v ?? 7 })}
                />
              </Field>
              {editable && (
                <IconButton
                  icon={<Icon icon={X} />}
                  variant="plain"
                  aria-label={t('marketing.settings.removeOverride')}
                  onClick={() =>
                    set('procedureIntervals', Object.fromEntries(overrides.filter(([k]) => k !== id)))
                  }
                />
              )}
            </div>
          ))}
          {editable && (
            <Field label={t('marketing.filter.addProcedure')} optional>
              <Select
                value=""
                onValueChange={(v) => set('procedureIntervals', { ...s.procedureIntervals, [v]: 120 })}
                options={procedures
                  .filter((p) => !(p.id in s.procedureIntervals))
                  .map((p) => ({ value: p.id, label: p.name }))}
              />
            </Field>
          )}
        </fieldset>
      )}

      <fieldset className="mkt-fieldset">
        <legend>{t('marketing.settings.window')}</legend>
        <p className="mkt-muted">{t('marketing.settings.windowHint')}</p>
        <div className="mkt-chips">
          {WEEKDAYS.map((d) => (
            <Checkbox
              key={d}
              // 2023-01-01 was a Sunday: day d of that week names the weekday in the person's language.
              label={weekday.format(new Date(Date.UTC(2023, 0, 1 + d, 12)))}
              checked={s.sendDays.includes(d)}
              disabled={!editable}
              onCheckedChange={(on) =>
                set('sendDays', on ? [...s.sendDays, d].sort() : s.sendDays.filter((x) => x !== d))
              }
            />
          ))}
        </div>
        <div className="mkt-two">
          <Field label={t('marketing.settings.from')} error={fieldText(t, error, 'sendFrom')}>
            <TextInput
              type="time"
              value={s.sendFrom}
              readOnly={!editable}
              onChange={(e) => set('sendFrom', e.target.value)}
            />
          </Field>
          <Field label={t('marketing.settings.until')} error={fieldText(t, error, 'sendUntil')}>
            <TextInput
              type="time"
              value={s.sendUntil}
              readOnly={!editable}
              onChange={(e) => set('sendUntil', e.target.value)}
            />
          </Field>
        </div>
      </fieldset>

      <div className="mkt-two">
        <Field
          label={t('marketing.settings.rate')}
          hint={t('marketing.settings.rateHint')}
          error={fieldText(t, error, 'ratePerMinute')}
        >
          <NumberInput
            value={s.ratePerMinute}
            min={1}
            max={600}
            decimals={0}
            readOnly={!editable}
            onValueChange={(v) => set('ratePerMinute', v ?? 1)}
          />
        </Field>
        <Field
          label={t('marketing.settings.cap')}
          hint={t('marketing.settings.capHint')}
          error={fieldText(t, error, 'frequencyCapDays')}
        >
          <NumberInput
            value={s.frequencyCapDays}
            min={0}
            max={90}
            decimals={0}
            unit={t('marketing.unit.daysShort')}
            readOnly={!editable}
            onValueChange={(v) => set('frequencyCapDays', v ?? 0)}
          />
        </Field>
        <Field
          label={t('marketing.settings.attribution')}
          hint={t('marketing.settings.attributionHint')}
          error={fieldText(t, error, 'attributionDays')}
        >
          <NumberInput
            value={s.attributionDays}
            min={1}
            max={90}
            decimals={0}
            unit={t('marketing.unit.daysShort')}
            readOnly={!editable}
            onValueChange={(v) => set('attributionDays', v ?? 1)}
          />
        </Field>
      </div>

      {editable ? (
        <div className="mkt-actions">
          <Button loading={busy} disabled={s.sendDays.length === 0} onClick={() => void save()}>
            {t('common.save')}
          </Button>
        </div>
      ) : (
        <p className="mkt-muted">{t('marketing.settings.readOnly')}</p>
      )}
    </div>
  );
}
