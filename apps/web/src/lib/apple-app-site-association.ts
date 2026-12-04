/**
 * Build 5B · universal links and passkeys for the iPhone/iPad app.
 *
 * The app opens these website paths itself when it is installed (apps/ios DeepLinkParser maps each one to the same
 * screen); without the app they stay on the website. Passkeys created on the website work in the app
 * (webcredentials) for the same domain. Built from configuration only: APPLE_TEAM_ID and IOS_BUNDLE_IDS.
 */
export const APP_LINK_PATHS: readonly { readonly path: string; readonly comment: string }[] = [
  { path: '/inicio', comment: 'Hoje' },
  { path: '/agenda', comment: 'Hoje (agenda do dia)' },
  { path: '/sessoes/*', comment: 'Sessão' },
  { path: '/emergencia', comment: 'Emergency Assist' },
  { path: '/emergencia/intercorrencias/*', comment: 'Intercorrência (linha do tempo)' },
  { path: '/copilot', comment: 'Copilot' },
  { path: '/voz', comment: 'Voice Clinic' },
  { path: '/espelho-ar', comment: 'Espelho AR' },
  { path: '/estudio-3d/*', comment: 'Escaneamento 3D do paciente' },
  { path: '/notificacoes', comment: 'Notificações' },
  { path: '/conta/notificacoes', comment: 'Ajustes de notificação' },
];

export interface AasaConfig {
  readonly teamId: string;
  readonly bundleIds: readonly string[];
}

/** Reads the configuration; null when it is not set (the file is then not served). */
export function aasaConfig(env: Record<string, string | undefined>): AasaConfig | null {
  const teamId = (env.APPLE_TEAM_ID ?? '').trim();
  const bundleIds = (env.IOS_BUNDLE_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!teamId && bundleIds.length === 0) return null;
  if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new Error('APPLE_TEAM_ID must be the 10-character Apple team id');
  if (bundleIds.length === 0)
    throw new Error('IOS_BUNDLE_IDS must list the app bundle ids (comma separated)');
  for (const b of bundleIds)
    if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(b))
      throw new Error(`IOS_BUNDLE_IDS: "${b}" is not a bundle id`);
  return { teamId, bundleIds };
}

export function appleAppSiteAssociation(config: AasaConfig) {
  const appIDs = config.bundleIds.map((b) => `${config.teamId}.${b}`);
  return {
    applinks: {
      details: [
        {
          appIDs,
          components: APP_LINK_PATHS.map((p) => ({ '/': p.path, comment: p.comment })),
        },
      ],
    },
    webcredentials: { apps: appIDs },
  };
}
