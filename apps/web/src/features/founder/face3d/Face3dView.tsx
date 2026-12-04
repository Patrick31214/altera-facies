'use client';

import { unwrap } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Icon, Pill, TopBar, useToast, type PillTone } from '@af/ui';
import { ArrowsClockwise, Cube, Pause, Play, StopCircle } from '@af/ui/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt, usePaged } from '../shared';
import { ReasonModal } from '../ReasonModal';
import type { BuiltinModel, EngineStatus, FacePack, PackPage } from './types';
import '../founder.css';
import './face3d.css';

export interface Face3dViewProps {
  engine: EngineStatus;
  packs: PackPage;
  builtin: readonly BuiltinModel[] | null;
}

export const PACK_STATUS_TONE: Record<FacePack['status'], PillTone> = {
  uploading: 'warn',
  uploaded: 'line',
  verifying: 'warn',
  verified: 'ink',
  rejected: 'err',
  installing: 'warn',
  installed: 'ok',
  failed: 'err',
  retired: 'line',
};

export const packKindKey = (kind: FacePack['kind']): MessageKey => `face3d.pack.kind.${kind}` as MessageKey;
export const packStatusKey = (status: FacePack['status']): MessageKey => `face3d.pack.status.${status}` as MessageKey;

/** /founder/motor-3d: the 3D engine (pause intake, stop everything), the built-in heads and the licensed packs. */
export function Face3dView({ engine, packs, builtin }: Face3dViewProps) {
  const { t } = useApp();
  return (
    <div className="page">
      <TopBar title={t('face3d.founder.title')} subtitle={t('face3d.founder.subtitle')} actions={<FounderTopActions />} />
      <div className="page-split founder-align-start">
        <EngineCard engine={engine} />
        <BuiltinCard builtin={builtin} />
      </div>
      <PacksCard first={packs} />
    </div>
  );
}

function EngineCard({ engine }: { engine: EngineStatus }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const fmt = useFmt();
  const [dialog, setDialog] = useState<'pause' | 'resume' | 'stop' | null>(null);
  const manage = can('platform.face_engine.manage', { kind: 'platform' });
  const paused = engine.intakePaused === true;
  // Build 6A · not started because the licensed model file is missing (named below).
  const modelMissing = engine.errorCode === 'face_engine_model_missing';
  const state: { tone: PillTone; key: MessageKey } = modelMissing
    ? { tone: 'warn', key: 'face3d.engine.modelMissing' }
    : !engine.configured
    ? { tone: 'warn', key: 'face3d.engine.notConfigured' }
    : !engine.reachable
      ? { tone: 'err', key: 'face3d.engine.unreachable' }
      : paused
        ? { tone: 'warn', key: 'face3d.engine.paused' }
        : { tone: 'ok', key: 'face3d.engine.running' };

  const setIntake = async (reason: string, pause: boolean) => {
    await call((api) => api.POST('/founder/face-engine/intake', { body: { paused: pause, reason } }));
    toast.success(pause ? t('face3d.engine.pausedToast') : t('face3d.engine.resumedToast'));
    router.refresh();
  };
  const stopAll = async (reason: string) => {
    const out = await call((api) => api.POST('/founder/face-engine/cancel-all', { body: { reason } }));
    toast.success(t('face3d.engine.stoppedToast', { count: out.cancelledRecords }));
    router.refresh();
  };

  return (
    <Card
      id="motor"
      eyebrow={t('face3d.engine.title')}
      actions={<Pill tone={state.tone}>{t(state.key)}</Pill>}
    >
      <dl className="face3d-facts">
        {modelMissing && (
          <div id="motor-falta">
            <dt>{t('face3d.engine.missing')}</dt>
            <dd>{t('face3d.engine.missingFile', { file: 'flame2023_Open.pkl' })}</dd>
          </div>
        )}
        <div>
          <dt>{t('face3d.engine.active')}</dt>
          <dd>{t('face3d.engine.activeValue', { queued: engine.active.queued, running: engine.active.running, storing: engine.active.storing })}</dd>
        </div>
        <div>
          <dt>{t('face3d.engine.last24h')}</dt>
          <dd>
            {t('face3d.engine.last24hValue', { ok: engine.last24h.succeeded, failed: engine.last24h.failed, cancelled: engine.last24h.cancelled })}
          </dd>
        </div>
        <div>
          <dt>{t('face3d.engine.cpu')}</dt>
          <dd>{t('face3d.engine.cpuValue', { minutes: fmt.int(Math.round(engine.last24h.cpuSeconds / 60)) })}</dd>
        </div>
        {engine.version && (
          <div>
            <dt>{t('face3d.engine.version')}</dt>
            <dd>{engine.version}</dd>
          </div>
        )}
        {engine.model && typeof engine.model.name === 'string' && (
          <div>
            <dt>{t('face3d.engine.model')}</dt>
            <dd>{engine.model.name}</dd>
          </div>
        )}
      </dl>
      <p className="small">{t('face3d.engine.costNote')}</p>
      {manage && engine.reachable && (
        <div className="face3d-actions">
          <Button variant={paused ? 'nacre' : 'ghost'} leadingIcon={<Icon icon={paused ? Play : Pause} />} onClick={() => setDialog(paused ? 'resume' : 'pause')}>
            {paused ? t('face3d.engine.resume') : t('face3d.engine.pause')}
          </Button>
          <Button variant="ghost" leadingIcon={<Icon icon={StopCircle} />} onClick={() => setDialog('stop')}>
            {t('face3d.engine.stopAll')}
          </Button>
        </div>
      )}
      <ReasonModal
        open={dialog === 'pause' || dialog === 'resume'}
        onOpenChange={(o) => !o && setDialog(null)}
        danger={dialog === 'pause'}
        title={dialog === 'pause' ? t('face3d.engine.pauseTitle') : t('face3d.engine.resumeTitle')}
        description={dialog === 'pause' ? t('face3d.engine.pauseBody') : t('face3d.engine.resumeBody')}
        confirmLabel={dialog === 'pause' ? t('face3d.engine.pause') : t('face3d.engine.resume')}
        onConfirm={(reason) => setIntake(reason, dialog === 'pause')}
      />
      <ReasonModal
        open={dialog === 'stop'}
        onOpenChange={(o) => !o && setDialog(null)}
        danger
        title={t('face3d.engine.stopTitle')}
        description={t('face3d.engine.stopBody')}
        confirmLabel={t('face3d.engine.stopAll')}
        onConfirm={stopAll}
      />
    </Card>
  );
}

const BUILTIN_TONE: Record<BuiltinModel['status'], PillTone> = { ready: 'ok', processing: 'warn', failed: 'err', not_installed: 'line' };

function BuiltinCard({ builtin }: { builtin: readonly BuiltinModel[] | null }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const manage = can('platform.face_pack.manage', { kind: 'platform' });
  if (!builtin) return null;
  const process = async (modelId: BuiltinModel['id']) => {
    setBusy(modelId);
    setError(null);
    try {
      await call((api) => api.POST('/founder/face-builtin/{modelId}/process', { body: {}, params: { path: { modelId } } }));
      toast.success(t('face3d.builtin.processingToast'));
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card id="modelos" eyebrow={t('face3d.builtin.title')}>
      <ul className="face3d-builtin">
        {builtin.map((m) => {
          const outdated = m.reconstruction?.anatomyOutdated === true;
          return (
            <li key={m.id}>
              <Icon icon={Cube} />
              <div>
                <strong>{t(m.id === 'model_female' ? 'face3d.source.model_female' : 'face3d.source.model_male')}</strong>
                <p className="small">{m.status === 'not_installed' ? t('face3d.builtin.notInstalledBody') : outdated ? t('face3d.builtin.outdated') : t(`face3d.builtin.status.${m.status}` as MessageKey)}</p>
              </div>
              <Pill tone={BUILTIN_TONE[m.status]}>{m.status === 'not_installed' ? t('common.comingSoon') : t(`face3d.builtin.status.${m.status}` as MessageKey)}</Pill>
              {manage && m.status !== 'not_installed' && m.status !== 'processing' && (
                <Button size="sm" variant={outdated || m.status === 'failed' ? 'primary' : 'ghost'} loading={busy === m.id} leadingIcon={<Icon icon={ArrowsClockwise} />} onClick={() => void process(m.id)}>
                  {m.status === 'ready' ? t('face3d.builtin.reprocess') : t('face3d.builtin.process')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <p className="small">{t('face3d.builtin.costNote')}</p>
      <ActionError error={error} />
    </Card>
  );
}

function PacksCard({ first }: { first: PackPage }) {
  const { t, can } = useApp();
  const { api } = useApi();
  const fmt = useFmt();
  const paged = usePaged(first, (cursor) => unwrap(api.GET('/founder/face-packs', { params: { query: { limit: 50, cursor } } })));
  return (
    <Card
      id="pacotes"
      eyebrow={t('face3d.pack.title')}
      actions={
        can('platform.face_pack.manage', { kind: 'platform' }) ? (
          <Link href="/founder/motor-3d/pacotes/enviar" className="af-button af-button--primary af-button--sm">
            {t('face3d.upload.title')}
          </Link>
        ) : undefined
      }
    >
      <p className="small">{t('face3d.pack.body')}</p>
      {paged.rows.length === 0 ? (
        <EmptyState title={t('face3d.pack.emptyTitle')} description={t('face3d.pack.emptyBody')} />
      ) : (
        <DataTable
          caption={t('face3d.pack.title')}
          rows={paged.rows}
          rowKey={(p) => p.id}
          columns={[
            {
              key: 'pack',
              header: t('face3d.pack.col.pack'),
              cell: (p) => (
                <Link href={`/founder/motor-3d/pacotes/${p.id}`} className="face3d-pack-link">
                  <strong>{t(packKindKey(p.kind))}</strong>
                  <span className="small">{p.target}</span>
                </Link>
              ),
            },
            { key: 'version', header: t('face3d.pack.col.version'), hideOnMobile: true, cell: (p) => [p.vendor, p.packVersion].filter(Boolean).join(' · ') || '—' },
            {
              key: 'licence',
              header: t('face3d.pack.col.licence'),
              hideOnMobile: true,
              cell: (p) => <Pill tone={p.commercialUse ? 'ok' : 'line'}>{p.commercialUse ? t('face3d.pack.commercial') : t('face3d.pack.notVerified')}</Pill>,
            },
            { key: 'status', header: t('face3d.pack.col.status'), cell: (p) => <Pill tone={PACK_STATUS_TONE[p.status]}>{t(packStatusKey(p.status))}</Pill> },
            { key: 'date', header: t('face3d.pack.col.date'), hideOnMobile: true, cell: (p) => fmt.date(p.installedAt ?? p.createdAt) },
          ]}
        />
      )}
      {paged.nextCursor && (
        <Button variant="ghost" loading={paged.loadingMore} onClick={() => void paged.loadMore()}>
          {t('founder.loadMore')}
        </Button>
      )}
      <ActionError error={paged.error} />
    </Card>
  );
}
