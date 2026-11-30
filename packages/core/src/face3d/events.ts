import { withContext } from '@af/db';
import type { Services } from '../actions/types';
import { L } from '../i18n/index';
import { defineNotificationCategory, notify } from '../platform/notifications';
import { clinicChannel, defineRealtimeTopic } from '../platform/realtime';
import type { Face3dEvents } from './ports';

/**
 * Build 3B · reconstruction progress over the platform's realtime channels (Build 2) and the notification when
 * a 3D face is ready or could not be made. Realtime payloads carry ids and the stage only; clients re-read the
 * record through the permission-checked API.
 */
export const FACE3D_TOPIC = defineRealtimeTopic({ topic: 'face3d', level: 'clinic', permission: 'face3d.reconstruction.read' });

export const FACE3D_READY_CATEGORY = defineNotificationCategory({
  key: 'face3d.reconstruction_finished',
  label: L('Rosto 3D pronto', '3D face ready', 'Rostro 3D listo'),
  description: L(
    'Quando um rosto 3D que você pediu fica pronto ou não pôde ser processado.',
    'When a 3D face you requested is ready or could not be processed.',
    'Cuando un rostro 3D que pidió está listo o no pudo procesarse.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  // Biometric health data: lock screens show only the category.
  pushPrivacy: 'generic',
});

const TITLES = {
  succeeded: L('O rosto 3D está pronto', 'The 3D face is ready', 'El rostro 3D está listo'),
  failed: L('O rosto 3D não pôde ser processado', 'The 3D face could not be processed', 'El rostro 3D no pudo procesarse'),
  cancelled: L('O processamento 3D foi cancelado', '3D processing was cancelled', 'El procesamiento 3D fue cancelado'),
} as const;

/** Where a finished reconstruction opens (law 13): resolved by the module that owns the subject (patients). */
export type ReconstructionLinkResolver = (services: Services, reconstructionId: string, organizationId: string | null) => Promise<string>;
let linkResolver: ReconstructionLinkResolver = (_s, id, org) => Promise.resolve(org ? `/estudio-3d?reconstrucao=${id}` : '/founder/motor-3d#modelos');
export function setReconstructionLinkResolver(resolver: ReconstructionLinkResolver): void {
  linkResolver = resolver;
}

export function platformFace3dEvents(services: Services): Face3dEvents {
  return {
    reconstructionProgress: async (e) => {
      if (!e.organizationId || !e.clinicId) return;
      await services.realtime.publish(clinicChannel(e.organizationId, e.clinicId, FACE3D_TOPIC.topic), {
        type: 'face3d.reconstruction.progress',
        data: { reconstructionId: e.reconstructionId, state: e.state, stage: e.stage, progress: Math.round(e.progress * 100) / 100 },
      });
    },
    reconstructionFinished: async (e) => {
      if (e.organizationId && e.clinicId) {
        await services.realtime.publish(clinicChannel(e.organizationId, e.clinicId, FACE3D_TOPIC.topic), {
          type: 'face3d.reconstruction.finished',
          data: { reconstructionId: e.reconstructionId, state: e.state, errorCode: e.errorCode },
        });
      }
      if (!e.requestedBy) return;
      const link = await linkResolver(services, e.reconstructionId, e.organizationId);
      const after: (() => Promise<void>)[] = [];
      await withContext(services.db, { scope: 'system' }, (tx) =>
        notify(
          { tx, services, afterCommit: (fn) => after.push(fn) },
          {
            userIds: [e.requestedBy as string],
            category: FACE3D_READY_CATEGORY.key,
            orgId: e.organizationId,
            clinicId: e.clinicId,
            title: TITLES[e.state],
            link,
            priority: 'normal',
            data: { reconstructionId: e.reconstructionId, state: e.state },
            source: { type: 'face_reconstruction', id: e.reconstructionId },
          },
        ),
      );
      for (const fn of after) await fn();
    },
  };
}

/** The events a process uses: the injected ones (tests) or the platform's realtime and notifications. */
export function face3dEvents(services: Services): Face3dEvents {
  return services.face3d?.events ?? platformFace3dEvents(services);
}
