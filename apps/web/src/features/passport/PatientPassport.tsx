'use client';

import { Button, Card, Checkbox, EmptyState, Pill, Skeleton, useToast } from '@af/ui';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { useFmt } from '../founder/shared';
import { failure } from '../patients/errors';
import { calendarDay, entryLine, kindKey, linkTone, quantity, SECTIONS, type LinkPage, type PassportData, type PassportLink, type ViewPage } from './lib';
import './passport.css';

const SEVERITY_TONE = { low: 'line', moderate: 'warn', high: 'err', critical: 'err' } as const;

/**
 * The Passport tab of the patient record: the history with products and lots (hyaluronidase
 * included), the alerts, and the share links with who created each one and why, what it shows,
 * its expiry and every opening. Creating a link opens over the record
 * (`/pacientes/<id>/passaporte/novo`); revoking asks for the reason. Everything is gated by the
 * Passport permissions; the server enforces them again.
 */
export function PatientPassport({ patientId, archived }: { patientId: string; archived: boolean }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const pathname = usePathname();
  const toast = useToast();
  const [data, setData] = useState<PassportData | null>(null);
  const [failed, setFailed] = useState(false);
  const [links, setLinks] = useState<LinkPage | null>(null);
  const [all, setAll] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [views, setViews] = useState<Record<string, ViewPage['items']>>({});
  const [viewCursor, setViewCursor] = useState<Record<string, string | null>>({});
  const canRead = can('passport.passport.read');
  const canLinks = can('passport.link.read');

  const loadPassport = useCallback(
    () =>
      call((api) => api.GET('/patients/{patientId}/passport', { params: { path: { patientId } } })).then(
        (d) => {
          setData(d);
          setFailed(false);
        },
        () => setFailed(true),
      ),
    [call, patientId],
  );
  const loadLinks = useCallback(
    (after: string | null = null) =>
      call((api) => api.GET('/patients/{patientId}/passport/links', { params: { path: { patientId }, query: { status: all ? 'all' : 'active', ...(after ? { cursor: after } : {}) } } })).then(
        (page) => setLinks((prev) => (after && prev ? { items: [...prev.items, ...page.items], nextCursor: page.nextCursor } : page)),
        () => setLinks({ items: [], nextCursor: null }),
      ),
    [call, patientId, all],
  );

  // Load, then again whenever an overlay over the record closes (a new link).
  const own = pathname === `/pacientes/${patientId}`;
  const loaded = useRef<string | null>(null);
  const key = `${patientId}:${all}`;
  useEffect(() => {
    if (loaded.current === key && !own) return;
    loaded.current = key;
    if (canRead) void loadPassport();
    if (canLinks) void loadLinks();
  }, [own, key, canRead, canLinks, loadPassport, loadLinks]);

  const moreViews = async (link: PassportLink) => {
    const after = viewCursor[link.id];
    try {
      const page = await call((api) => api.GET('/passport/links/{linkId}/views', { params: { path: { linkId: link.id }, query: after ? { cursor: after } : {} } }));
      setViews((prev) => ({ ...prev, [link.id]: [...(after ? (prev[link.id] ?? []) : []), ...page.items] }));
      setViewCursor((prev) => ({ ...prev, [link.id]: page.nextCursor }));
    } catch (e) {
      toast.error(failure(t, e) ?? t('common.errorGeneric'));
    }
  };

  if (!canRead && !canLinks) return <EmptyState size="compact" title={t('passport.noAccess')} />;
  const p = data?.passport;

  return (
    <div className="patient-stack">
      {canRead &&
        (failed ? (
          <p className="af-error-text" role="alert">
            {t('passport.loadFailed')}
          </p>
        ) : !p ? (
          <Skeleton height={180} />
        ) : (
          <>
            <Card eyebrow={t('passport.title')} title={t('passport.id', { code: p.patient.passportCode })}>
              <ul className="passport-facts">
                <li>{t('passport.sessions', { n: p.summary.sessions })}</li>
                <li>{t('passport.lots', { n: p.summary.lots })}</li>
                {p.summary.lastSessionAt && <li>{t('passport.lastSession', { date: fmt.date(p.summary.lastSessionAt) })}</li>}
                {p.summary.nextReturnOn && <li>{t('passport.nextReturn', { date: calendarDay(p.summary.nextReturnOn, fmt.locale) })}</li>}
                {p.photos && <li>{t('passport.photos', { n: p.photos.length })}</li>}
                <li className="muted">{t('passport.generatedAt', { date: fmt.dateTime(p.generatedAt) })}</li>
              </ul>
            </Card>

            {p.alerts && (
              <Card eyebrow={t('passport.alerts')} count={p.alerts.length || undefined}>
                {p.alerts.length === 0 ? (
                  <p className="muted small">{t('passport.noAlerts')}</p>
                ) : (
                  <ul className="patient-list">
                    {p.alerts.map((a, i) => (
                      <li key={i} className="patient-list__row">
                        <strong>{t(`passport.alert.${a.kind}`)}</strong>
                        <Pill size="sm" tone={SEVERITY_TONE[a.severity]}>
                          {t(`passport.severity.${a.severity}`)}
                        </Pill>
                        <span>{a.description}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}

            {p.entries && (
              <Card eyebrow={t('passport.history')} count={p.entries.length || undefined}>
                {p.entries.length === 0 ? (
                  <p className="muted small">{t('passport.noHistory')}</p>
                ) : (
                  <div className="passport-table-wrap">
                    <table className="passport-table">
                      <thead>
                        <tr>
                          <th scope="col">{t('passport.col.date')}</th>
                          <th scope="col">{t('passport.col.what')}</th>
                          <th scope="col">{t('passport.col.lot')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {p.entries.map((e) => (
                          <tr key={e.id}>
                            <td className="passport-nowrap">
                              {fmt.date(e.date)}
                              <br />
                              <span className="muted small">
                                {e.sessionNumber ? t('passport.session', { n: e.sessionNumber }) : ''} {e.signed ? t('passport.signed') : t('passport.unsigned')}
                              </span>
                            </td>
                            <td>
                              <strong>{entryLine(e, t)}</strong>
                              <span className="muted small passport-block">{[e.clinicName, e.professionalName].filter(Boolean).join(' · ')}</span>
                              {e.applications.map((a, i) => (
                                <span key={i} className="small passport-block">
                                  {a.productName ?? t(kindKey(a.productKind))}
                                  {a.brand ? ` (${a.brand})` : ''} — {t('passport.applied', { quantity: quantity(a.quantity, fmt.locale), unit: t(`passport.unit.${a.unit}`), region: a.regionLabel, side: t(`passport.side.${a.side}`) })}
                                </span>
                              ))}
                            </td>
                            <td className="passport-mono">
                              {e.applications.map((a, i) => (
                                <span key={i} className="passport-block">
                                  {a.lotCode ?? t('passport.noLot')}
                                  {a.expiresOn ? ` · ${calendarDay(a.expiresOn, fmt.locale)}` : ''}
                                </span>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )}

            {p.products && (
              <Card eyebrow={t('passport.products')} count={p.products.length || undefined}>
                {p.products.length === 0 ? (
                  <p className="muted small">{t('passport.noProducts')}</p>
                ) : (
                  <div className="passport-table-wrap">
                    <table className="passport-table">
                      <thead>
                        <tr>
                          <th scope="col">{t('passport.col.product')}</th>
                          <th scope="col">{t('passport.col.lot')}</th>
                          <th scope="col">{t('passport.col.expires')}</th>
                          <th scope="col">{t('passport.col.uses')}</th>
                          <th scope="col">{t('passport.col.total')}</th>
                          <th scope="col">{t('passport.col.lastUsed')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {p.products.map((x, i) => (
                          <tr key={i}>
                            <td>
                              <strong>{x.productName ?? t(kindKey(x.productKind))}</strong>
                              <span className="muted small passport-block">{[t(kindKey(x.productKind)), x.brand].filter(Boolean).join(' · ')}</span>
                            </td>
                            <td className="passport-mono">{x.lotCode ?? t('passport.noLot')}</td>
                            <td className="passport-nowrap">{x.expiresOn ? calendarDay(x.expiresOn, fmt.locale) : '—'}</td>
                            <td>{x.uses}</td>
                            <td className="passport-nowrap">
                              {quantity(x.total.value, fmt.locale)} {t(`passport.unit.${x.total.unit}`)}
                            </td>
                            <td className="passport-nowrap">{fmt.date(x.lastUsedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )}
          </>
        ))}

      {canLinks && (
        <Card
          eyebrow={t('passport.links')}
          count={links?.items.length || undefined}
          actions={
            can('passport.link.create') && !archived ? (
              <Button size="sm" variant="nacre" href={`/pacientes/${patientId}/passaporte/novo?aba=passaporte`}>
                {t('passport.links.new')}
              </Button>
            ) : undefined
          }
        >
          <div className="passport-stack">
            {data && !data.sharingConsent && <Pill tone="warn">{t('passport.links.consentMissing')}</Pill>}
            <Checkbox label={t('passport.links.showAll')} checked={all} onCheckedChange={setAll} />
            {!links ? (
              <Skeleton height={80} />
            ) : links.items.length === 0 ? (
              <p className="muted small">{t('passport.links.empty')}</p>
            ) : (
              <ul className="patient-list">
                {links.items.map((l) => {
                  const shown = views[l.id] ?? l.recentViews;
                  return (
                    <li key={l.id} className="passport-link">
                      <div className="passport-link__head">
                        <strong>{l.recipientLabel ?? t('passport.link.untitled')}</strong>
                        <Pill size="sm" tone={linkTone(l.status)}>
                          {t(`passport.link.status.${l.status}`)}
                        </Pill>
                        {l.hasAccessCode && (
                          <Pill size="sm" tone="neutral">
                            {t('passport.link.code')}
                          </Pill>
                        )}
                        {l.status === 'active' && can('passport.link.revoke') && (
                          <Button size="sm" variant="ghost" onClick={() => setRevoking(l.id)}>
                            {t('passport.link.revoke')}
                          </Button>
                        )}
                      </div>
                      <span className="small">
                        {SECTIONS.filter((s) => l.sections.includes(s))
                          .map((s) => t(`passport.section.${s}`))
                          .join(', ')}
                      </span>
                      <span className="muted small">
                        {l.createdVia === 'portal' ? t('passport.link.byPatient') : l.createdByName ? t('passport.link.byStaff', { name: l.createdByName }) : t('passport.link.byStaffUnnamed')} · {fmt.dateTime(l.createdAt)}
                        {l.creationReason ? ` · ${t('passport.link.reason', { reason: l.creationReason })}` : ''}
                      </span>
                      <span className="muted small">
                        {l.status === 'revoked' && l.revokedAt
                          ? `${t('passport.link.revokedAt', { date: fmt.dateTime(l.revokedAt) })}${l.revokedVia ? ` ${t(`passport.link.revokedVia.${l.revokedVia}`)}` : ''}${l.revocationReason ? ` · ${t('passport.link.reason', { reason: l.revocationReason })}` : ''}`
                          : l.status === 'expired'
                            ? t('passport.link.expired', { date: fmt.dateTime(l.expiresAt) })
                            : t('passport.link.expires', { date: fmt.dateTime(l.expiresAt) })}
                      </span>
                      <span className="small">
                        {t('passport.link.views', { n: l.viewCount })}
                        {l.lastViewedAt ? ` · ${t('passport.link.lastView', { date: fmt.dateTime(l.lastViewedAt) })}` : ''}
                      </span>
                      {shown.length > 0 && (
                        <ul className="passport-views" aria-label={t('passport.link.viewsTitle')}>
                          {shown.map((v) => (
                            <li key={v.id}>
                              {fmt.dateTime(v.viewedAt)} · {v.device}
                              {v.viewer ? ` · ${v.viewer}` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                      {l.viewCount > shown.length && viewCursor[l.id] !== null && (
                        <Button size="sm" variant="quiet" onClick={() => void moreViews(l)}>
                          {t('lgpd.loadMore')}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {links?.nextCursor && (
              <Button size="sm" variant="quiet" onClick={() => void loadLinks(links.nextCursor)}>
                {t('lgpd.loadMore')}
              </Button>
            )}
          </div>
        </Card>
      )}

      <ReasonModal
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('passport.link.revokeTitle')}
        description={t('passport.link.revokeBody')}
        confirmLabel={t('passport.link.revoke')}
        danger
        onConfirm={async (reason) => {
          const linkId = revoking!;
          await call((api) => api.POST('/passport/links/{linkId}/revoke', { params: { path: { linkId } }, body: { reason } }));
          toast.success(t('passport.link.revoked'));
          await loadLinks();
        }}
      />
    </div>
  );
}
