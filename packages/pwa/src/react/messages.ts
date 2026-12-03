/** Interface text of the PWA parts (pt-BR first, en and es ready). */
export type PwaLocale = 'pt-BR' | 'en' | 'es';

export const pwaMessagesPtBR = {
  offline: 'Sem conexão. Você está vendo a última versão salva.',
  offlineQueued: 'Sem conexão · {n} ação(ões) aguardando para enviar',
  backOnline: 'Conexão restabelecida',
  syncing: 'Enviando ações pendentes…',
  outboxFailed: '{n} ação(ões) não puderam ser enviadas. Revise.',
  updateReady: 'Nova versão disponível.',
  updateApply: 'Atualizar',
  enablePush: 'Ativar notificações neste celular',
  enablePushDesktop: 'Ativar notificações neste aparelho',
  pushEnabled: 'Notificações ativadas. Enviamos um teste agora.',
  pushDenied: 'As notificações estão bloqueadas neste navegador. Libere nas configurações do site.',
  pushUnsupported: 'Este navegador não oferece notificações push.',
  pushUnavailable: 'As notificações push ainda não estão configuradas neste servidor.',
  installTitle: 'Instale o app para receber notificações',
  installIntro: 'No iPhone e no iPad, as notificações só funcionam com o app na Tela de Início.',
  installStep1: 'Toque em Compartilhar',
  installStep2: 'Escolha “Adicionar à Tela de Início”',
  installStep3: 'Abra o app pela Tela de Início e ative as notificações',
  installButton: 'Instalar o app',
  installDone: 'Entendi',
  removeDevice: 'Remover este aparelho',
  thisDevice: 'Este aparelho',
  takePhoto: 'Tirar foto',
  choosePhoto: 'Escolher foto',
} as const;

export type PwaMessages = Record<keyof typeof pwaMessagesPtBR, string>;

/** Loads one locale's messages on demand, so a bundle only carries pt-BR (the default) up front. */
export function loadPwaMessages(locale: PwaLocale): Promise<PwaMessages> {
  return import('./messages-all').then((m) => m.pwaMessages[locale]);
}

export const fmt = (s: string, params: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
