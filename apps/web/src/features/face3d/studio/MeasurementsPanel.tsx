'use client';

import { Button, GlassPanel, Icon, Pill, Spinner } from '@af/ui';
import { Ruler } from '@af/ui/icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/app-context';
import type { StudioHead } from '../model';
import { fetchJson } from '../viewer/loaders';
import {
  measureFormat,
  measurementGroups,
  measurementTrust,
  parseMeasurements,
  type Measurements,
  type Text,
} from './measurements';

export interface MeasurementsPanelProps {
  /** The head on screen; the panel shows nothing without its `measurementsUrl` (the server gives it only to who may read the head). */
  readonly head: StudioHead;
}

type Load =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'ready'; readonly measurements: Measurements | null };

/** Groups shown before "Ver todas as medidas" (the first screenful on a phone). */
const FIRST_GROUPS = 2;

/**
 * "MEDIDAS": the facial measurements of the head on screen, read from the engine's `measurements.json` (signed URL,
 * same as the head's other assets). Always labelled as estimated and educational (law 18), with how far to trust
 * them for this head's origin. Mount it with `key={head.reconstructionId}` so a new head starts a fresh load.
 */
export function MeasurementsPanel({ head }: MeasurementsPanelProps) {
  const { t, locale } = useApp();
  const url = head.measurementsUrl;
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    fetchJson(url, abort.signal).then(
      (raw) => setLoad({ state: 'ready', measurements: parseMeasurements(raw) }),
      () => {
        if (!abort.signal.aborted) setLoad({ state: 'failed' });
      },
    );
    return () => abort.abort();
  }, [url, attempt]);

  const retry = useCallback(() => {
    setLoad({ state: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  const groups = useMemo(
    () =>
      load.state === 'ready' && load.measurements
        ? measurementGroups(load.measurements, measureFormat(locale))
        : [],
    [load, locale],
  );
  const text = (x: Text) => t(x.key, x.params);

  if (!url) return null;
  const fidelity = load.state === 'ready' ? (load.measurements?.fidelity ?? head.fidelity) : head.fidelity;
  const shown = expanded ? groups : groups.slice(0, FIRST_GROUPS);
  return (
    <GlassPanel
      className="studio-measure"
      eyebrow={
        <span className="studio-eyebrow">
          <Icon icon={Ruler} size={14} />
          {t('studio.measure.title')}
        </span>
      }
      actions={
        <Pill tone="warn" size="sm">
          {t('studio.measure.badge')}
        </Pill>
      }
    >
      {load.state === 'loading' && (
        <p className="studio-muted-small studio-measure__status" role="status">
          <Spinner size={14} label={null} /> {t('studio.measure.loading')}
        </p>
      )}
      {load.state === 'failed' && (
        <div className="studio-measure__status" role="alert">
          <p className="studio-note">{t('studio.measure.error')}</p>
          <Button size="sm" variant="quiet" onClick={retry}>
            {t('studio.measure.retry')}
          </Button>
        </div>
      )}
      {load.state === 'ready' && groups.length === 0 && (
        <p className="studio-note">{t('studio.measure.unavailable')}</p>
      )}
      {groups.length > 0 && (
        <>
          {shown.map((g) => (
            <section key={g.id} className="studio-measure__group" aria-label={t(g.title)}>
              <h3 className="studio-measure__title">{t(g.title)}</h3>
              {g.rows.length > 0 && (
                <dl className="studio-measure__rows">
                  {g.rows.map((r) => (
                    <div key={r.id} className="studio-measure__row">
                      <dt>{text(r.label)}</dt>
                      <dd>
                        <span className="studio-measure__value">{r.value}</span>
                        {r.hint && <span className="studio-measure__hint">{text(r.hint)}</span>}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              {g.note && <p className="studio-note">{text(g.note)}</p>}
            </section>
          ))}
          {groups.length > FIRST_GROUPS && (
            <Button size="sm" variant="quiet" aria-expanded={expanded} onClick={() => setExpanded((e) => !e)}>
              {expanded ? t('studio.measure.less') : t('studio.measure.more')}
            </Button>
          )}
          <p className="studio-note studio-measure__trust">{t(measurementTrust(fidelity))}</p>
        </>
      )}
    </GlassPanel>
  );
}
