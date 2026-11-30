import { Button, EmptyState, Icon, TopBar } from '@af/ui';
import { Buildings, LockSimple, MagnifyingGlass } from '@phosphor-icons/react/dist/ssr';
import type { ReactNode } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import type { MessageKey } from '@/i18n';
import { getT } from '@/lib/locale';
import { DeniedSheet } from './DeniedSheet';
import { PhotosOverlay, PhotosPage } from './PhotosRoutes';
import { face3dContext, isUuid, loadPhotosContext, type Loaded } from './server';
import './pages.css';

/** Server entries shared by the full pages and the intercepted overlays of the 3D modules. */

export type Face3dStateKind = 'no_clinic' | 'denied' | 'not_found' | 'not_included';

/** A refusal of the API as the page's state. */
export function stateOf(r: Loaded<unknown>): Face3dStateKind | null {
  if (r.ok) return null;
  if (r.status === 404) return 'not_found';
  if (r.entitlement) return 'not_included';
  if (r.code === 'tenant_invalid') return 'no_clinic';
  return 'denied';
}

const STATE_TEXT: Record<Face3dStateKind, { title: MessageKey; body: MessageKey }> = {
  no_clinic: { title: 'face3dPages.state.noClinicTitle', body: 'face3dPages.state.noClinicBody' },
  denied: { title: 'face3dPages.state.deniedTitle', body: 'face3dPages.state.deniedBody' },
  not_found: { title: 'face3dPages.state.notFoundTitle', body: 'face3dPages.state.notFoundBody' },
  not_included: { title: 'face3dPages.state.notIncludedTitle', body: 'face3dPages.state.notIncludedBody' },
};

/** A whole-page state (no unit selected, not allowed, not found), with the way back. */
export async function Face3dState({ title, kind, back }: { title: MessageKey; kind: Face3dStateKind; back?: { href: string; label: MessageKey } }) {
  const t = await getT();
  const icon = kind === 'no_clinic' ? Buildings : kind === 'not_found' ? MagnifyingGlass : LockSimple;
  return (
    <div className="page">
      <TopBar title={t(title)} actions={<ClinicTopActions />} />
      <EmptyState
        size="roomy"
        icon={<Icon icon={icon} />}
        title={t(STATE_TEXT[kind].title)}
        description={t(STATE_TEXT[kind].body)}
        action={
          back ? (
            <Button variant="ghost" href={back.href}>
              {t(back.label)}
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}

interface PhotosRouteProps {
  readonly mode: 'intercepted' | 'page';
  readonly flow: 'reconstruction' | 'standardized';
  readonly patientId: string;
  readonly sessao: string | null;
}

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
