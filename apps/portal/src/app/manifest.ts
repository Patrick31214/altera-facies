import { buildManifest } from '@af/pwa/manifest';
import type { MetadataRoute } from 'next';
import { translator } from '@/i18n';

/** The patient portal's manifest (law 20: installable, with its own app id and icons). */
export default function manifest(): MetadataRoute.Manifest {
  const t = translator('pt-BR');
  return buildManifest({
    app: 'portal',
    lang: 'pt-BR',
    startUrl: '/',
    description: t('auth.subtitle'),
    shortcuts: [
      { name: t('shell.nav.appointments'), url: '/consultas' },
      { name: t('shell.nav.messages'), url: '/mensagens' },
      { name: t('shell.nav.care'), url: '/cuidados' },
    ],
  }) as MetadataRoute.Manifest;
}
