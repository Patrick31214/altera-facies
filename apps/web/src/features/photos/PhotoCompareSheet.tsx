'use client';

import { Button, EmptyState, Field, Icon, Pill, SegmentedControl, Select, Skeleton } from '@af/ui';
import { Cube, MagicWand } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { confirmedPrice, priceInForce, priceText, readyPrice, UNKNOWN_PRICE, type PriceState } from '../face3d/pages/price';
import { useFmt } from '../founder/shared';
import type { PatientSession } from '../patients/types';
import { sessionFailure } from '../sessions/errors';
import { alignTransform, defaultComparison, evolutionHref, orderPairs, photoCompareHref, sessionsWithPhotos, slotKey, type PhotoSessionChoice } from './logic';
import type { ComparePair, Photo, PhotoCheck } from './types';
import './photos.css';

const POLL_MS = 3000;
const POLL_LIMIT = 100;

/**
 * Before and after (`/pacientes/<id>/fotos/comparar?antes=&depois=`): two sessions' standardized photos
 * angle by angle, with a wipe slider or side by side. On request (it costs) Build 3B's Photo AI checks
 * pose, light and sharpness and aligns both photos to the same frame.
 */
export function PhotoCompareSheet({ mode, patientId, before, after }: { mode: 'intercepted' | 'page'; patientId: string; before: string | null; after: string | null }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref={`/pacientes/${patientId}?aba=fotos`} size="xl" eyebrow={t('photos.compare.eyebrow')} title={t('photos.compare.title')} description={t('photos.compare.description')}>
      <Compare patientId={patientId} before={before} after={after} />
    </RouteSheet>
  );
}

async function allPhotos(call: ReturnType<typeof useApi>['call'], patientId: string): Promise<Photo[]> {
  const out: Photo[] = [];
  let cursor: string | undefined;
  // The patient's standardized photos (a few hundred at most over years): enough to list the sessions.
  for (let page = 0; page < 10; page += 1) {
    const r = await call((api) => api.GET('/patients/{patientId}/photos', { params: { path: { patientId }, query: { kind: 'standardized', limit: 200, ...(cursor ? { cursor } : {}) } } }));
    out.push(...r.items);
    if (!r.nextCursor) break;
    cursor = r.nextCursor;
  }
  return out;
}

function Compare({ patientId, before, after }: { patientId: string; before: string | null; after: string | null }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const fmt = useFmt();
  const [choices, setChoices] = useState<PhotoSessionChoice[] | null>(null);
  const [sessions, setSessions] = useState<Map<string, PatientSession>>(new Map());
  const [loadedPairs, setLoadedPairs] = useState<{ key: string; pairs: ComparePair[] } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [view, setView] = useState<'wipe' | 'side'>('wipe');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    allPhotos(call, patientId).then(
      (photos) => live && setChoices(sessionsWithPhotos(photos)),
      (e) => live && (setChoices([]), setError(sessionFailure(t, e) ?? t('photos.loadFailed'))),
    );
    if (can('clinical.session.read'))
      call((api) => api.GET('/patients/{patientId}/sessions', { params: { path: { patientId }, query: { limit: 200 } } })).then(
        (r) => live && setSessions(new Map(r.items.map((s) => [s.id, s]))),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [call, can, patientId, t]);

  const pick = useMemo(() => (choices ? defaultComparison(choices, before, after) : null), [choices, before, after]);
  const pairKey = pick ? `${pick.before}:${pick.after}` : '';
  const pairs = loadedPairs?.key === pairKey ? loadedPairs.pairs : null;

  useEffect(() => {
    if (!pick) return;
    let live = true;
    const key = `${pick.before}:${pick.after}`;
    call((api) => api.GET('/patients/{patientId}/photos/comparison', { params: { path: { patientId }, query: { beforeSessionId: pick.before, afterSessionId: pick.after } } })).then(
      (r) => {
        if (!live) return;
        const ordered = orderPairs(r.pairs);
        setLoadedPairs({ key, pairs: ordered });
        setActive((cur) => (cur && ordered.some((p) => slotKey(p) === cur) ? cur : ordered.find((p) => p.before && p.after) ? slotKey(ordered.find((p) => p.before && p.after)!) : ordered[0] ? slotKey(ordered[0]) : null));
      },
      (e) => live && (setLoadedPairs({ key, pairs: [] }), setError(sessionFailure(t, e) ?? t('photos.loadFailed'))),
    );
    return () => {
      live = false;
    };
  }, [call, patientId, pick, t]);

  if (choices === null) return <Skeleton height={420} />;
  if (!pick) return <EmptyState size="compact" title={t('photos.compare.needTwo')} description={t('photos.compare.needTwoHint')} />;

  const label = (c: PhotoSessionChoice) => {
    const s = sessions.get(c.sessionId);
    return s ? t('photos.compare.sessionLabel', { number: s.number, date: fmt.date(s.startsAt), n: c.count }) : t('photos.compare.dateLabel', { date: fmt.date(c.lastTakenAt), n: c.count });
  };
  const go = (b: string, a: string) => router.replace(photoCompareHref(patientId, b, a), { scroll: false });
  const pair = pairs?.find((p) => slotKey(p) === active) ?? null;

  return (
    <div className="photo-compare">
      <div className="photo-compare__pick">
        <Field label={t('photos.compare.before')}>
          <Select value={pick.before} options={choices.map((c) => ({ value: c.sessionId, label: label(c), disabled: c.sessionId === pick.after }))} onValueChange={(v) => go(v, pick.after)} />
        </Field>
        <Field label={t('photos.compare.after')}>
          <Select value={pick.after} options={choices.map((c) => ({ value: c.sessionId, label: label(c), disabled: c.sessionId === pick.before }))} onValueChange={(v) => go(pick.before, v)} />
        </Field>
      </div>

      {pairs === null ? (
        <Skeleton height={360} />
      ) : pairs.length === 0 ? (
        <EmptyState size="compact" title={t('photos.compare.noPairs')} />
      ) : (
        <>
          <div className="photo-compare__chips" role="tablist" aria-label={t('photos.compare.angles')}>
            {pairs.map((p) => {
              const k = slotKey(p);
              return (
                <button key={k} type="button" role="tab" aria-selected={k === active} className={`photo-chip${k === active ? ' photo-chip--active' : ''}`} onClick={() => setActive(k)}>
                  {p.expression === 'neutral' ? t(`patients.angle.${p.angle}`) : t(`patients.expression.${p.expression}`)}
                  {!(p.before && p.after) && <span className="muted"> · {t('photos.compare.onlyOne')}</span>}
                </button>
              );
            })}
          </div>
          <SegmentedControl<'wipe' | 'side'>
            size="sm"
            aria-label={t('photos.compare.view')}
            value={view}
            onValueChange={setView}
            options={[
              { value: 'wipe', label: t('photos.compare.view.wipe') },
              { value: 'side', label: t('photos.compare.view.side') },
            ]}
          />
          {pair && <PairView key={`${pick.before}:${pick.after}:${slotKey(pair)}`} patientId={patientId} pair={pair} view={view} />}
        </>
      )}
      {error && (
        <p className="af-error-text" role="alert">
          {error}
        </p>
      )}
      <div className="session-links">
        <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Cube} />} href={evolutionHref(patientId)}>
          {t('photos.compare.evolution3d')}
        </Button>
      </div>
    </div>
  );
}

type Aligned = { readonly state: 'idle' } | { readonly state: 'running' } | { readonly state: 'done'; readonly checks: readonly PhotoCheck[] } | { readonly state: 'failed'; readonly message: string };

function PairView({ patientId, pair, view }: { patientId: string; pair: ComparePair; view: 'wipe' | 'side' }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const [split, setSplit] = useState(50);
  const [aligned, setAligned] = useState<Aligned>({ state: 'idle' });
  const [width, setWidth] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);

  const ids = [pair.before?.id, pair.after?.id].filter((x): x is string => !!x);
  // Photo AI costs: its price is on screen before the tap and sent with it (the server refuses a stale one).
  const mayCheck = can('face_ai.photo.check');
  const [price, setPrice] = useState<PriceState>(UNKNOWN_PRICE);
  const loadPrice = useCallback(() => {
    void call((api) => api.GET('/face-ai/photo-checks/price')).then(
      (r) => live.current && setPrice(readyPrice(r.unitPrice)),
      () => undefined,
    );
  }, [call]);
  useEffect(() => {
    if (mayCheck) loadPrice();
  }, [mayCheck, loadPrice]);
  const align = useCallback(async () => {
    const confirmed = confirmedPrice(price);
    if (confirmed === undefined) return;
    setAligned({ state: 'running' });
    try {
      const ref = await call((api) =>
        api.POST('/patients/{patientId}/photo-checks', { params: { path: { patientId } }, body: { photoIds: ids, confirmedPrice: confirmed } }),
      );
      const read = () => call((api) => api.GET('/patients/{patientId}/photo-checks', { params: { path: { patientId }, query: { analysisId: ref.id } } }));
      const finished = (state: string | undefined) => state === 'succeeded' || state === 'failed';
      let r = await read();
      for (let i = 0; i < POLL_LIMIT && live.current && !finished(r.analysis?.state); i += 1) {
        await new Promise((res) => setTimeout(res, POLL_MS));
        r = await read();
      }
      if (!live.current) return;
      if (r.analysis?.state === 'succeeded') setAligned({ state: 'done', checks: r.checks });
      else setAligned({ state: 'failed', message: t('photos.compare.alignFailed') });
    } catch (e) {
      const inForce = priceInForce(e);
      if (inForce && live.current) setPrice(inForce);
      const code = (e as { code?: unknown } | null)?.code;
      const guided = code === 'price_changed' ? t('face3dPages.error.price_changed') : code === 'consent_required' ? t('face3dPages.error.consent_required') : null;
      if (live.current) setAligned({ state: 'failed', message: guided ?? sessionFailure(t, e) ?? t('photos.compare.alignFailed') });
    }
  }, [call, ids, patientId, price, t]);

  const checkOf = (id: string | undefined) => (aligned.state === 'done' && id ? (aligned.checks.find((c) => c.photoId === id) ?? null) : null);
  const image = (p: Photo | null, side: 'before' | 'after') => {
    if (!p) return <div className="photo-compare__missing">{t('photos.compare.missingSide')}</div>;
    const check = checkOf(p.id);
    const transform = check?.alignment ? alignTransform(check.alignment.matrix, check.alignment.canonicalSize, width) : null;
    const alt = t('photos.compare.alt', { side: t(`photos.compare.${side}`), date: fmt.date(p.takenAt) });
    // Signed, short-lived URLs of the encrypted file store (served `private`): not optimisable by next/image.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={p.url} alt={alt} referrerPolicy="no-referrer" decoding="async" className={transform ? 'photo-compare__img photo-compare__img--aligned' : 'photo-compare__img'} style={transform ? { transform } : undefined} />;
  };

  return (
    <div className="photo-compare__stage">
      {view === 'wipe' && pair.before && pair.after ? (
        <div className="photo-compare__wipe" ref={box}>
          <div className="photo-compare__layer">{image(pair.before, 'before')}</div>
          <div className="photo-compare__layer" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
            {image(pair.after, 'after')}
          </div>
          <span className="photo-compare__divider" style={{ left: `${split}%` }} aria-hidden="true" />
          <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} aria-label={t('photos.compare.slider')} className="photo-compare__range" />
          <span className="photo-compare__tag photo-compare__tag--before">{t('photos.compare.before')}</span>
          <span className="photo-compare__tag photo-compare__tag--after">{t('photos.compare.after')}</span>
        </div>
      ) : (
        <div className="photo-compare__side">
          <figure>
            <div className="photo-compare__box" ref={box}>
              {image(pair.before, 'before')}
            </div>
            <figcaption className="small">{t('photos.compare.before')}</figcaption>
          </figure>
          <figure>
            <div className="photo-compare__box">{image(pair.after, 'after')}</div>
            <figcaption className="small">{t('photos.compare.after')}</figcaption>
          </figure>
        </div>
      )}

      {mayCheck && ids.length > 0 && (
        <div className="photo-compare__ai">
          <Button
            size="sm"
            variant="nacre"
            leadingIcon={<Icon icon={MagicWand} />}
            loading={aligned.state === 'running'}
            disabled={price.kind === 'unknown'}
            onClick={() => void align()}
          >
            {aligned.state === 'done' ? t('photos.compare.alignAgain') : t('photos.compare.align')}
          </Button>
          <span className="muted small">
            {priceText(price, (p) => fmt.money(p.amountCents, p.currency), {
              amount: (amount) => t('face3dPages.photos.checkCostAmount', { amount }),
              generic: t('photos.compare.alignCost'),
              unknown: `${t('photos.compare.alignCost')} ${t('face3dPages.price.unknown')}`,
            })}
          </span>
          {price.kind === 'unknown' && (
            <Button size="sm" variant="quiet" onClick={loadPrice}>
              {t('face3dPages.price.retry')}
            </Button>
          )}
          {aligned.state === 'failed' && <p className="af-error-text">{aligned.message}</p>}
          {aligned.state === 'done' && (
            <ul className="photo-compare__checks">
              {[pair.before, pair.after].map((p, i) => {
                const c = checkOf(p?.id);
                if (!p || !c) return null;
                const failed = c.checks.filter((x) => !x.ok);
                return (
                  <li key={p.id}>
                    <Pill size="sm" tone={c.passed ? 'ok' : 'warn'} dot>
                      {t(i === 0 ? 'photos.compare.before' : 'photos.compare.after')}: {c.passed ? t('photos.compare.checkOk') : t('photos.compare.checkOff')}
                    </Pill>
                    {failed.length > 0 && <span className="small muted"> {failed.map((x) => x.message).join(' · ')}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
