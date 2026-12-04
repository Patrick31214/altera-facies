'use client';

import { Button, DataTable, Icon, Pill, useToast } from '@af/ui';
import { CheckCircle, DownloadSimple, ShieldCheck, XCircle } from '@af/ui/icons';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt, WithOverlay } from '../shared';
import { ReasonModal } from '../ReasonModal';
import { PACK_STATUS_TONE, packKindKey, packStatusKey } from './Face3dView';
import type { FacePack } from './types';

interface Report {
  files?: { path: string; sha256: string; size: number; ok: boolean }[];
  problems?: { code: string; message: string }[];
  layers?: string[];
  template?: { model?: string; sha256?: string; matches?: boolean };
}

const bytes = (n: number, locale: string) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} MB` : `${Math.ceil(n / 1024).toLocaleString(locale)} KB`;

/** One licensed pack: licence, checksums, the verification report and the next step (verify, install, retire). */
export function PackDetailOverlay({ mode, pack }: { mode: 'intercepted' | 'page'; pack: FacePack }) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const fmt = useFmt();
  const manage = can('platform.face_pack.manage', { kind: 'platform' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [retiring, setRetiring] = useState(false);
  const report = (pack.verification ?? {}) as Report;
  const licence = pack.licence as { id?: string; attribution?: string; commercialUse?: boolean };

  const run = async (fn: () => Promise<unknown>, message: string, close: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast.success(message);
      close();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <RouteSheet
      mode={mode}
      parentHref="/founder/motor-3d#pacotes"
      size="lg"
      eyebrow={t(packKindKey(pack.kind))}
      title={pack.target}
      headerAside={<Pill tone={PACK_STATUS_TONE[pack.status]}>{t(packStatusKey(pack.status))}</Pill>}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.close')}
              </Button>
              {manage && ['uploaded', 'rejected', 'failed', 'verified'].includes(pack.status) && (
                <Button
                  variant={pack.status === 'verified' ? 'ghost' : 'primary'}
                  loading={busy}
                  leadingIcon={<Icon icon={ShieldCheck} />}
                  onClick={() => void run(() => call((api) => api.POST('/founder/face-packs/{packId}/verify', { body: {}, params: { path: { packId: pack.id } } })), t('face3d.pack.verifiedToast'), () => overlay.closeAfterSave(t('face3d.pack.verifiedToast')))}
                >
                  {t('face3d.pack.verify')}
                </Button>
              )}
              {manage && pack.status === 'verified' && (
                <Button
                  variant="nacre"
                  loading={busy}
                  leadingIcon={<Icon icon={DownloadSimple} />}
                  onClick={() => void run(() => call((api) => api.POST('/founder/face-packs/{packId}/install', { body: {}, params: { path: { packId: pack.id } } })), t('face3d.pack.installToast'), () => overlay.closeAfterSave(t('face3d.pack.installToast')))}
                >
                  {t('face3d.pack.install')}
                </Button>
              )}
              {manage && pack.status === 'installed' && (
                <Button variant="danger" onClick={() => setRetiring(true)}>
                  {t('face3d.pack.retire')}
                </Button>
              )}
              <ReasonModal
                open={retiring}
                onOpenChange={setRetiring}
                danger
                title={t('face3d.pack.retireTitle')}
                description={t('face3d.pack.retireBody')}
                confirmLabel={t('face3d.pack.retire')}
                onConfirm={async (reason) => {
                  await call((api) => api.POST('/founder/face-packs/{packId}/retire', { body: { reason }, params: { path: { packId: pack.id } } }));
                  overlay.closeAfterSave(t('face3d.pack.retiredToast'));
                }}
              />
            </>
          )}
        </WithOverlay>
      }
    >
      <dl className="face3d-facts">
        <div>
          <dt>{t('face3d.pack.vendor')}</dt>
          <dd>{[pack.vendor, pack.packKey, pack.packVersion].filter(Boolean).join(' · ') || '—'}</dd>
        </div>
        <div>
          <dt>{t('face3d.pack.licence')}</dt>
          <dd>
            {licence.id ?? '—'}
            {licence.attribution ? <span className="small"> · {licence.attribution}</span> : null}{' '}
            <Pill tone={pack.commercialUse ? 'ok' : 'err'}>{pack.commercialUse ? t('face3d.pack.commercial') : t('face3d.pack.noCommercial')}</Pill>
          </dd>
        </div>
        <div>
          <dt>{t('face3d.pack.file')}</dt>
          <dd>
            {pack.fileName ?? '—'} · {bytes(pack.byteSize, locale)}
          </dd>
        </div>
        <div>
          <dt>SHA-256</dt>
          <dd className="face3d-mono">{pack.sha256}</dd>
        </div>
        {report.template && (
          <div>
            <dt>{t('face3d.pack.template')}</dt>
            <dd>
              {report.template.model ?? '—'}{' '}
              <Pill tone={report.template.matches ? 'ok' : 'err'}>{report.template.matches ? t('face3d.pack.templateOk') : t('face3d.pack.templateMismatch')}</Pill>
            </dd>
          </div>
        )}
        {report.layers && report.layers.length > 0 && (
          <div>
            <dt>{t('face3d.pack.layers')}</dt>
            <dd>{report.layers.map((l) => t(`face3d.layer.${l}` as never)).join(', ')}</dd>
          </div>
        )}
        <div>
          <dt>{t('face3d.pack.history')}</dt>
          <dd>
            {t('face3d.pack.uploadedAt', { date: fmt.dateTime(pack.createdAt) })}
            {pack.verifiedAt && <> · {t('face3d.pack.verifiedAt', { date: fmt.dateTime(pack.verifiedAt) })}</>}
            {pack.installedAt && <> · {t('face3d.pack.installedAt', { date: fmt.dateTime(pack.installedAt) })}</>}
            {pack.retiredAt && <> · {t('face3d.pack.retiredAt', { date: fmt.dateTime(pack.retiredAt) })}</>}
          </dd>
        </div>
      </dl>

      {report.problems && report.problems.length > 0 && (
        <section aria-labelledby="pack-problems" className="face3d-problems">
          <h3 id="pack-problems" className="af-eyebrow">
            {t('face3d.pack.problems')}
          </h3>
          <ul>
            {report.problems.map((p) => (
              <li key={`${p.code}-${p.message}`}>
                <Icon icon={XCircle} /> <strong>{p.code}</strong> — {p.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      {report.files && report.files.length > 0 && (
        <DataTable
          caption={t('face3d.pack.files')}
          density="compact"
          rows={report.files}
          rowKey={(f) => f.path}
          columns={[
            { key: 'path', header: t('face3d.pack.col.path'), cell: (f) => f.path },
            { key: 'size', header: t('face3d.pack.col.size'), numeric: true, hideOnMobile: true, cell: (f) => bytes(f.size, locale) },
            {
              key: 'ok',
              header: t('face3d.pack.col.checksum'),
              cell: (f) => (f.ok ? <Pill tone="ok" icon={<Icon icon={CheckCircle} />}>{t('face3d.pack.checksumOk')}</Pill> : <Pill tone="err">{t('face3d.pack.checksumBad')}</Pill>),
            },
          ]}
        />
      )}
      <ActionError error={error} />
    </RouteSheet>
  );
}
