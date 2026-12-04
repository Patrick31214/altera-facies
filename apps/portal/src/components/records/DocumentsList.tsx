'use client';

import { Button, EmptyState, Icon, Pill, Sheet, useToast } from '@af/ui';
import { CaretRight, ClipboardText } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mergeById } from '@/lib/lists';
import { useParamOverlay } from '@/lib/overlay';
import { errorText, usePortal } from '@/lib/portal';
import { sortDocuments, type PortalDocument } from '@/lib/records';
import { formatDate } from '@/lib/format';
import { SignSheet } from '../sign/SignSheet';

type Page = { items: readonly PortalDocument[]; nextCursor: string | null };

/**
 * "Documentos": every document of every clinic the patient is linked to, the ones waiting for the
 * patient's signature first. A document opens over the list (`?documento=<id>`) with its download;
 * signing opens over it (`?assinar=<id>`). Downloads are short-lived signed links.
 */
export function DocumentsList({ first, timeZone }: { first: Page; timeZone: string }) {
  const { t, locale, call } = usePortal();
  const toast = useToast();
  const router = useRouter();
  const viewer = useParamOverlay('documento');
  const signing = useParamOverlay('assinar');
  const [more, setMore] = useState<PortalDocument[]>([]);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [loading, setLoading] = useState<string | null>(null);
  const docs = sortDocuments(mergeById([...first.items, ...more]));
  const open = docs.find((d) => d.id === viewer.value) ?? null;
  const toSign = docs.find((d) => d.id === signing.value && d.awaitingSignature) ?? null;
  const multi = new Set(docs.map((d) => d.clinicName)).size > 1;

  const loadMore = async () => {
    if (!cursor) return;
    setLoading('more');
    try {
      const page = await call((api) => api.GET('/portal/documents', { params: { query: { cursor } } }));
      setMore((prev) => [...prev, ...page.items]);
      setCursor(page.nextCursor);
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setLoading(null);
    }
  };

  const download = async (d: PortalDocument) => {
    setLoading(d.id);
    try {
      const r = await call((api, idem) => api.POST('/portal/patients/{patientId}/documents/{documentId}/download', { params: { path: { patientId: d.patientId, documentId: d.id } }, body: {}, headers: idem }));
      window.location.assign(r.url);
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setLoading(null);
    }
  };

  // SignSheet opens one signing request per sheet, so this need not keep its identity across renders.
  const startSigning = () =>
    toSign
      ? call((api, idem) => api.POST('/portal/patients/{patientId}/documents/{documentId}/sign', { params: { path: { patientId: toSign.patientId, documentId: toSign.id } }, body: {}, headers: idem }))
      : Promise.reject(new Error('no document to sign'));

  if (docs.length === 0) return <EmptyState icon={<Icon icon={ClipboardText} />} description={t('documents.none')} />;

  return (
    <>
      <ul className="portal-list portal-list--cards">
        {docs.map((d) => (
          <li key={d.id}>
            <button type="button" className={d.awaitingSignature ? 'portal-tile portal-tile--attention' : 'portal-tile'} onClick={() => viewer.open(d.id)}>
              <Icon icon={ClipboardText} size={22} />
              <span className="portal-tile__text">
                <span className="portal-tile__title">{d.title}</span>
                <span className="portal-tile__meta">{[multi ? d.clinicName : null, formatDate(d.issuedAt, locale, timeZone)].filter(Boolean).join(' · ')}</span>
              </span>
              {d.awaitingSignature ? <span className="portal-tile__action">{t('documents.toSign')}</span> : <Pill size="sm" tone={d.status === 'signed' ? 'ok' : 'line'}>{t(`documents.status.${d.status}`)}</Pill>}
              <Icon icon={CaretRight} size={16} />
            </button>
          </li>
        ))}
      </ul>
      {cursor && (
        <Button variant="ghost" loading={loading === 'more'} onClick={() => void loadMore()}>
          {t('common.loadMore')}
        </Button>
      )}
      {open && (
        <Sheet open size="md" onOpenChange={(o) => !o && viewer.close()} title={open.title} description={open.clinicName} closeLabel={t('common.close')}>
          <div className="stack">
            <dl className="sign-facts">
              <div>
                <dt className="muted small">{t('documents.kindLabel')}</dt>
                <dd>{t(`documents.kind.${open.kind}`)}</dd>
              </div>
              <div>
                <dt className="muted small">{t('documents.issued')}</dt>
                <dd>{formatDate(open.issuedAt, locale, timeZone)}</dd>
              </div>
              <div>
                <dt className="muted small">{t('documents.pages')}</dt>
                <dd>{open.pageCount}</dd>
              </div>
              {open.patientSignedAt && (
                <div>
                  <dt className="muted small">{t('documents.signedOn')}</dt>
                  <dd>{formatDate(open.patientSignedAt, locale, timeZone)}</dd>
                </div>
              )}
            </dl>
            {open.awaitingSignature && (
              <>
                {open.linkExpiresAt && <p className="muted small">{t('documents.linkUntil', { date: formatDate(open.linkExpiresAt, locale, timeZone) })}</p>}
                <Button variant="nacre" fullWidth onClick={() => signing.open(open.id)}>
                  {t('documents.sign')}
                </Button>
              </>
            )}
            <Button variant="ghost" fullWidth loading={loading === open.id} onClick={() => void download(open)}>
              {open.status === 'signed' ? t('documents.downloadSigned') : t('documents.download')}
            </Button>
          </div>
        </Sheet>
      )}
      {toSign && (
        <SignSheet
          title={toSign.title}
          start={startSigning}
          onClose={signing.close}
          onSigned={() => {
            signing.close();
            toast.success(t('documents.signed'));
            router.refresh();
          }}
        />
      )}
    </>
  );
}
