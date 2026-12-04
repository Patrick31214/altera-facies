'use client';

import { Button, Card, EmptyState, Field, Icon, Modal, Pill, Sheet, Spinner, Textarea, useToast } from '@af/ui';
import { CaretRight, Eye, LinkSimple, LockSimple, ShareNetwork } from '@af/ui/icons';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { formatDayTime } from '@/lib/format';
import { mergeById } from '@/lib/lists';
import { useParamOverlay } from '@/lib/overlay';
import { linkTone, sectionsText, upsertLink, type PassportLink, type PassportLinkPage, type PassportSettings, type PassportView } from '@/lib/passport';
import { errorText, usePatient, usePortal } from '@/lib/portal';
import { ShareSheet } from './ShareSheet';

/**
 * The interactive half of the Passport page: the share button, the list of shared links with their
 * openings, one link's detail (`?link=<id>`, also the target of the "your Passport was opened"
 * notification) and ending a link. The card and the history above it are rendered on the server
 * (`card`, `children`).
 */
export function PassportScreen({ card, links, settings, children }: { card: ReactNode; links: PassportLinkPage; settings: PassportSettings; children: ReactNode }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const toast = useToast();
  const share = useParamOverlay('compartilhar');
  const detail = useParamOverlay('link');
  const [items, setItems] = useState<PassportLink[]>([...links.items]);
  const [cursor, setCursor] = useState(links.nextCursor);
  const [loading, setLoading] = useState(false);
  const tz = patient.clinic.timeZone;

  const [lookupFailed, setLookupFailed] = useState(false);
  const fetchPage = useCallback(
    (after: string) => call((api) => api.GET('/portal/patients/{patientId}/passport/links', { params: { path: { patientId: patient.patientId }, query: { status: 'all', cursor: after } } })),
    [call, patient.patientId],
  );
  const append = (page: PassportLinkPage) => {
    setItems((prev) => mergeById([...prev, ...page.items]));
    setCursor(page.nextCursor);
  };

  const loadMore = async () => {
    if (!cursor) return;
    setLoading(true);
    try {
      append(await fetchPage(cursor));
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setLoading(false);
    }
  };

  // A notification may point at a link further down the list: keep reading pages until it is found.
  const wanted = detail.value;
  const open = wanted ? (items.find((l) => l.id === wanted) ?? null) : null;
  useEffect(() => {
    if (!wanted || open || !cursor || lookupFailed) return;
    let live = true;
    fetchPage(cursor).then(
      (page) => {
        if (!live) return;
        setItems((prev) => mergeById([...prev, ...page.items]));
        setCursor(page.nextCursor);
      },
      () => {
        if (live) setLookupFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [wanted, open, cursor, lookupFailed, fetchPage]);

  const shareButton = (
    <Button variant="nacre" fullWidth leadingIcon={<Icon icon={ShareNetwork} size={18} />} onClick={() => share.open()} disabled={!settings.patientLinksEnabled}>
      {t('passport.share')}
    </Button>
  );

  return (
    <>
      <div className="passport-card-wrap">
        {card}
        {shareButton}
        {!settings.patientLinksEnabled && <p className="muted small">{t('passport.new.disabled')}</p>}
      </div>

      {children}

      <Card padding="md" title={t('passport.links')} icon={<Icon icon={LinkSimple} />}>
        <p className="muted small">{t('passport.linksHint')}</p>
        {items.length === 0 ? (
          <EmptyState description={t('passport.noLinks')} />
        ) : (
          <ul className="portal-list">
            {items.map((l) => (
              <li key={l.id}>
                <button type="button" className="portal-row" onClick={() => detail.open(l.id)}>
                  <span className="portal-row__text">
                    <span className="portal-row__title">
                      {l.recipientLabel ?? t('passport.link.untitled')}
                      <Pill size="sm" tone={linkTone(l.status)}>
                        {t(`passport.link.status.${l.status}`)}
                      </Pill>
                      {l.hasAccessCode && <Icon icon={LockSimple} size={14} aria-label={t('passport.link.code')} />}
                    </span>
                    <span className="portal-row__meta">{statusLine(t, l, locale, tz)}</span>
                    <span className="portal-row__meta">
                      <Icon icon={Eye} size={14} /> {t('passport.link.views', { n: l.viewCount })}
                      {l.lastViewedAt ? ` · ${t('passport.link.lastView', { date: formatDayTime(l.lastViewedAt, locale, tz) })}` : ''}
                    </span>
                  </span>
                  <Icon icon={CaretRight} size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {cursor && (
          <Button variant="quiet" fullWidth loading={loading} onClick={() => void loadMore()}>
            {t('common.loadMore')}
          </Button>
        )}
      </Card>

      {share.value && settings.patientLinksEnabled && <ShareSheet settings={settings} onClose={share.close} onCreated={(link) => setItems((prev) => upsertLink(prev, link))} />}
      {wanted && open && <LinkSheet link={open} onClose={detail.close} onChanged={(link) => setItems((prev) => upsertLink(prev, link))} />}
      {wanted && !open && (!cursor || lookupFailed) && (
        <Sheet open size="md" onOpenChange={(o) => !o && detail.close()} title={t('passport.link.title')} closeLabel={t('common.close')}>
          <EmptyState description={t('errors.notFound')} />
        </Sheet>
      )}
    </>
  );
}

type T = ReturnType<typeof usePortal>['t'];

function statusLine(t: T, l: PassportLink, locale: ReturnType<typeof usePortal>['locale'], tz: string): string {
  if (l.status === 'revoked' && l.revokedAt) return t('passport.link.revokedAt', { date: formatDayTime(l.revokedAt, locale, tz) });
  if (l.status === 'expired') return t('passport.link.expiredAt', { date: formatDayTime(l.expiresAt, locale, tz) });
  return t('passport.link.expiresAt', { date: formatDayTime(l.expiresAt, locale, tz) });
}

/** One link: what it shows, who created it and why, every opening, and ending it. */
function LinkSheet({ link, onClose, onChanged }: { link: PassportLink; onClose: () => void; onChanged: (link: PassportLink) => void }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const toast = useToast();
  const confirm = useParamOverlay('encerrar');
  const [views, setViews] = useState<PassportView[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const tz = patient.clinic.timeZone;

  const fetchViews = useCallback(
    (after?: string) => call((api) => api.GET('/portal/patients/{patientId}/passport/links/{linkId}/views', { params: { path: { patientId: patient.patientId, linkId: link.id }, query: after ? { cursor: after } : {} } })),
    [call, link.id, patient.patientId],
  );

  const load = async (after: string) => {
    setLoading(true);
    try {
      const page = await fetchViews(after);
      setViews((prev) => mergeById([...(prev ?? []), ...page.items]));
      setCursor(page.nextCursor);
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setLoading(false);
    }
  };

  // The first page of openings, again whenever the count changes.
  const viewCount = link.viewCount;
  useEffect(() => {
    let live = true;
    fetchViews().then(
      (page) => {
        if (!live) return;
        setViews([...page.items]);
        setCursor(page.nextCursor);
      },
      (error: unknown) => {
        if (!live) return;
        setViews([]);
        toast.error(errorText(t, error));
      },
    );
    return () => {
      live = false;
    };
  }, [fetchViews, viewCount, t, toast]);

  const revoke = async () => {
    setBusy(true);
    try {
      const updated = await call((api, idem) =>
        api.POST('/portal/patients/{patientId}/passport/links/{linkId}/revoke', { params: { path: { patientId: patient.patientId, linkId: link.id } }, body: { reason: reason.trim() || null }, headers: idem }),
      );
      onChanged(updated);
      toast.success(t('passport.link.revoked'));
      confirm.close();
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(false);
    }
  };

  const created = formatDayTime(link.createdAt, locale, tz);
  const origin = link.createdVia === 'portal' ? t('passport.link.byYou', { date: created }) : link.createdByName ? t('passport.link.byClinic', { name: link.createdByName, date: created }) : t('passport.link.byClinicUnnamed', { date: created });

  return (
    <>
      <Sheet
        open
        size="md"
        onOpenChange={(o) => !o && onClose()}
        title={link.recipientLabel ?? t('passport.link.untitled')}
        eyebrow={t('passport.link.title')}
        headerAside={
          <Pill tone={linkTone(link.status)} dot>
            {t(`passport.link.status.${link.status}`)}
          </Pill>
        }
        closeLabel={t('common.close')}
        footer={
          link.status === 'active' ? (
            <Button variant="danger" fullWidth onClick={() => confirm.open()}>
              {t('passport.link.revoke')}
            </Button>
          ) : undefined
        }
      >
        <div className="stack">
          <dl className="passport-facts">
            <dt>{t('passport.new.sections')}</dt>
            <dd>{sectionsText(t, link.sections)}</dd>
            <dt>{t('passport.new.validity')}</dt>
            <dd>{statusLine(t, link, locale, tz)}</dd>
            <dt>{t('passport.link.viewsTitle')}</dt>
            <dd>{t('passport.link.views', { n: link.viewCount })}</dd>
          </dl>
          <p className="muted small">{origin}</p>
          {link.createdVia === 'staff' && link.creationReason && <p className="muted small">{t('passport.link.reason', { reason: link.creationReason })}</p>}
          {link.hasAccessCode && <p className="muted small">{t('passport.link.code')}</p>}
          {link.status === 'revoked' && <p className="muted small">{link.revokedVia === 'consent' ? t('passport.link.revokedByConsent') : link.revokedVia === 'staff' ? t('passport.link.revokedByClinic') : null}</p>}
          {link.status === 'revoked' && link.revocationReason && <p className="muted small">{t('passport.link.reason', { reason: link.revocationReason })}</p>}

          <h3 className="portal-subtitle">{t('passport.link.viewsTitle')}</h3>
          {views === null ? (
            <Spinner />
          ) : views.length === 0 ? (
            <p className="muted small">{t('passport.link.noViews')}</p>
          ) : (
            <ul className="portal-list">
              {views.map((v) => (
                <li key={v.id} className="portal-row">
                  <Icon icon={Eye} size={18} />
                  <span className="portal-row__text">
                    <span className="portal-row__title">{formatDayTime(v.viewedAt, locale, tz)}</span>
                    <span className="portal-row__meta">{[v.device, v.viewer || t('passport.link.viewer')].filter(Boolean).join(' · ')}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {cursor && (
            <Button variant="quiet" fullWidth loading={loading} onClick={() => void load(cursor)}>
              {t('common.loadMore')}
            </Button>
          )}
        </div>
      </Sheet>
      {confirm.value && link.status === 'active' && (
        <Modal
          open
          role="alertdialog"
          size="sm"
          onOpenChange={(o) => !o && confirm.close()}
          title={t('passport.link.revokeTitle')}
          description={t('passport.link.revokeBody')}
          closeLabel={t('common.close')}
          footer={
            <div className="row row--end">
              <Button variant="ghost" onClick={confirm.close}>
                {t('common.cancel')}
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void revoke()}>
                {t('passport.link.revoke')}
              </Button>
            </div>
          }
        >
          <Field label={t('passport.link.revokeReason')}>
            <Textarea value={reason} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </Modal>
      )}
    </>
  );
}
