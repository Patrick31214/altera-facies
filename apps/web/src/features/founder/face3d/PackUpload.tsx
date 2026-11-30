'use client';

import { Button, Field, Icon, ProgressBar, Select, TextInput, useToast } from '@af/ui';
import { UploadSimple } from '@phosphor-icons/react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay } from '../shared';
import { packTargets, uploadPack, type PackKind } from './packUpload';

const AR_LAYERS = ['muscles', 'arteries', 'veins', 'nerves', 'fat', 'smas_ligaments', 'bone', 'risk_zones'] as const;

/** Uploads a licensed pack (anatomy, a built-in head, or an iPhone AR texture) in resumable, checksummed parts. */
export function PackUploadOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const fileId = useId();
  const [kind, setKind] = useState<PackKind>('anatomy');
  const [target, setTarget] = useState<string>('anatomy');
  const [file, setFile] = useState<File | null>(null);
  const [licence, setLicence] = useState({ id: '', attribution: '', commercialUse: false });
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const needsLicence = kind === 'ar_layer';
  const valid = !!file && (!needsLicence || (licence.id.trim() && licence.attribution.trim() && licence.commercialUse));

  const chooseKind = (k: PackKind) => {
    setKind(k);
    setTarget(packTargets(k)[0]!);
  };

  const submit = async (closeAfterSave: (m?: string) => void) => {
    if (!file || !valid) return;
    setError(null);
    setProgress(0);
    try {
      const pack = await uploadPack({
        call,
        file,
        kind,
        target,
        licence: needsLicence ? { id: licence.id.trim(), attribution: licence.attribution.trim(), commercialUse: licence.commercialUse } : undefined,
        onProgress: setProgress,
      });
      toast.success(t('face3d.upload.doneToast'));
      closeAfterSave(t('face3d.upload.doneToast'));
      router.push(`/founder/motor-3d/pacotes/${pack.id}`);
    } catch (e) {
      setError(e);
      setProgress(null);
    }
  };

  return (
    <RouteSheet
      mode={mode}
      parentHref="/founder/motor-3d#pacotes"
      size="lg"
      eyebrow={t('face3d.pack.title')}
      title={t('face3d.upload.title')}
      description={t('face3d.upload.body')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()} disabled={progress !== null}>
                {t('common.cancel')}
              </Button>
              <Button leadingIcon={<Icon icon={UploadSimple} />} disabled={!valid} loading={progress !== null} onClick={() => void submit((m) => overlay.closeAfterSave(m))}>
                {t('face3d.upload.send')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <div className="face3d-upload">
        <Field label={t('face3d.upload.kind')}>
          <Select
            value={kind}
            onValueChange={(v) => chooseKind(v)}
            options={(['anatomy', 'builtin_head', 'ar_layer'] as const).map((k) => ({ value: k, label: t(`face3d.pack.kind.${k}`) }))}
          />
        </Field>
        {kind === 'builtin_head' && (
          <Field label={t('face3d.upload.model')}>
            <Select value={target} onValueChange={setTarget} options={packTargets('builtin_head').map((v) => ({ value: v, label: t(v === 'model_female' ? 'face3d.source.model_female' : 'face3d.source.model_male') }))} />
          </Field>
        )}
        {kind === 'ar_layer' && (
          <>
            <Field label={t('face3d.upload.layer')} hint={t('face3d.upload.arkitNote')}>
              <Select value={target} onValueChange={setTarget} options={AR_LAYERS.map((l) => ({ value: `arkit_face_v1:${l}`, label: t(`face3d.layer.${l}`) }))} />
            </Field>
            <Field label={t('face3d.upload.licenceId')}>
              <TextInput value={licence.id} onChange={(e) => setLicence({ ...licence, id: e.target.value })} maxLength={120} />
            </Field>
            <Field label={t('face3d.upload.attribution')}>
              <TextInput value={licence.attribution} onChange={(e) => setLicence({ ...licence, attribution: e.target.value })} maxLength={500} />
            </Field>
            <label className="face3d-upload__check">
              <input type="checkbox" checked={licence.commercialUse} onChange={(e) => setLicence({ ...licence, commercialUse: e.target.checked })} />
              {t('face3d.upload.commercialUse')}
            </label>
          </>
        )}
        <Field label={t('face3d.upload.file')} hint={t('face3d.upload.fileHint')} id={fileId}>
          <input id={fileId} type="file" accept=".zip,application/zip" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        {progress !== null && (
          <>
            <p className="small" aria-live="polite">
              {t('face3d.upload.progress', { value: Math.round(progress * 100) })}
            </p>
            <ProgressBar value={Math.round(progress * 100)} aria-label={t('face3d.upload.title')} />
          </>
        )}
        <ActionError error={error} />
      </div>
    </RouteSheet>
  );
}
