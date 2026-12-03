import { TopBar } from '@af/ui';
import type { ReactNode } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import type { MessageKey } from '@/i18n';
import { getT } from '@/lib/locale';
import { DeniedSheet } from '../DeniedSheet';
import { PhotosOverlay, PhotosPage } from '../PhotosRoutes';
import { face3dContext, isUuid, loadPhotosContext } from '../server';
import '../pages.css';
import { stateOf } from './stateOf';
import { Face3dState } from './Face3dState';
import { type Face3dStateKind, type PhotosRouteProps } from './shared';

/** /estudio-3d/<patient>/fotos and /face-ai/<patient>/fotos, as an overlay or a page. */
export async function PhotosRoute({ mode, flow, patientId, sessao }: PhotosRouteProps): Promise<ReactNode> {
  const t = await getT();
  const base = flow === 'reconstruction' ? `/estudio-3d/${patientId}` : `/face-ai/${patientId}`;
  const parentHref = `${base}${isUuid(sessao) ? `?sessao=${sessao}` : ''}`;
  const titleKey: MessageKey = flow === 'reconstruction' ? 'face3dPages.photos.titleReconstruction' : 'face3dPages.photos.titleStandardized';
  const { can, selection } = await face3dContext();
  const allowed = can.photoCreate && (flow === 'standardized' || can.reconstructionCreate);
  const refuse = (kind: Face3dStateKind) =>
    mode === 'intercepted' ? (
      <DeniedSheet parentHref={parentHref} reason={kind === 'not_found' ? 'not_found' : 'denied'} />
    ) : (
      <Face3dState title={titleKey} kind={kind} back={{ href: parentHref, label: 'face3dPages.state.back' }} />
    );
  if (!selection.clinicId) return refuse('no_clinic');
  if (!isUuid(patientId)) return refuse('not_found');
  if (!allowed) return refuse('denied');
  const loaded = await loadPhotosContext(patientId, sessao, can);
  if (!loaded.ok) return refuse(stateOf(loaded) ?? 'denied');
  const ctx = loaded.data;
  const subtitle = [ctx.patientName ?? t('face3dPages.photos.patient'), ctx.sessionNumber ? t('face3dPages.timeline.session', { number: ctx.sessionNumber }) : null]
    .filter(Boolean)
    .join(' · ');
  const input = {
    mode: flow,
    patientId,
    subtitle,
    sessionId: ctx.sessionId,
    consents: ctx.consents,
    can: {
      consentRecord: can.consentRecord,
      photoCheck: can.photoCheck,
      reconstructionCreate: can.reconstructionCreate,
      reconstructionCancel: can.reconstructionCancel,
    },
  };
  if (mode === 'intercepted') return <PhotosOverlay flow={input} parentHref={parentHref} />;
  return (
    <div className="page">
      <TopBar title={t(titleKey)} subtitle={subtitle} actions={<ClinicTopActions />} />
      <PhotosPage flow={input} parentHref={parentHref} />
    </div>
  );
}
