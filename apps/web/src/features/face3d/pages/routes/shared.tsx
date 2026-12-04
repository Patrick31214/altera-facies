import type { MessageKey } from '@/i18n';
import '../pages.css';

/** Server entries shared by the full pages and the intercepted overlays of the 3D modules. */

export type Face3dStateKind = 'no_clinic' | 'denied' | 'not_found' | 'not_included';

export const STATE_TEXT: Record<Face3dStateKind, { title: MessageKey; body: MessageKey }> = {
  no_clinic: { title: 'face3dPages.state.noClinicTitle', body: 'face3dPages.state.noClinicBody' },
  denied: { title: 'face3dPages.state.deniedTitle', body: 'face3dPages.state.deniedBody' },
  not_found: { title: 'face3dPages.state.notFoundTitle', body: 'face3dPages.state.notFoundBody' },
  not_included: { title: 'face3dPages.state.notIncludedTitle', body: 'face3dPages.state.notIncludedBody' },
};

export interface PhotosRouteProps {
  readonly mode: 'intercepted' | 'page';
  readonly flow: 'reconstruction' | 'standardized';
  readonly patientId: string;
  readonly sessao: string | null;
}
