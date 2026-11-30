import { buildManifest } from '@af/pwa/manifest';
import type { MetadataRoute } from 'next';

/** The web app manifest (law 20). */
export default function manifest(): MetadataRoute.Manifest {
  return buildManifest({
    app: 'web',
    lang: 'pt-BR',
    startUrl: '/inicio',
    description: 'Gestão da clínica de harmonização facial: agenda, pacientes, prontuário, estoque e mensagens.',
    shareTarget: true,
    shortcuts: [
      { name: 'Agenda de hoje', url: '/agenda' },
      { name: 'Pacientes', url: '/pacientes' },
      { name: 'Emergência', url: '/emergencia' },
    ],
  }) as MetadataRoute.Manifest;
}
