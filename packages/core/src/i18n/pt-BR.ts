/**
 * pt-BR — the source catalog. Every user-facing server text lives here; en and es must
 * define exactly the same keys (enforced by the type checker and a unit test).
 * Interpolation: {name}. The brand name is interpolated as {brand}, never written.
 */
export const ptBR = {
  // Errors (contracts.md §3 codes)
  'errors.bad_request': 'Requisição inválida.',
  'errors.validation_failed': 'Alguns campos precisam de correção.',
  'errors.invalid_cursor': 'O marcador de página é inválido. Recarregue a lista.',
  'errors.unauthenticated': 'Entre na sua conta para continuar.',
  'errors.session_expired': 'Sua sessão expirou. Entre novamente.',
  'errors.invalid_credentials': 'E-mail ou senha incorretos.',
  'errors.mfa_required': 'Confirme sua identidade com o segundo fator.',
  'errors.mfa_setup_required': 'Configure a verificação em duas etapas para continuar.',
  'errors.mfa_invalid_code': 'Código inválido. Tente novamente.',
  'errors.step_up_required': 'Por segurança, confirme sua identidade novamente.',
  'errors.csrf_invalid': 'A requisição não pôde ser verificada. Recarregue a página.',
  'errors.permission_denied': 'Você não tem permissão para esta ação.',
  'errors.founder_protected': 'A conta do Founder é protegida e não pode ser alterada desta forma.',
  'errors.tenant_invalid': 'Você não tem acesso a esta clínica ou organização.',
  'errors.account_locked': 'Conta temporariamente bloqueada por excesso de tentativas. Tente novamente em alguns minutos.',
  'errors.account_disabled': 'Esta conta está desativada.',
  'errors.not_found': 'Não encontrado.',
  'errors.conflict': 'O registro foi alterado por outra pessoa. Recarregue e tente novamente.',
  'errors.already_exists': 'Já existe um registro com estes dados.',
  'errors.idempotency_key_reused': 'Esta chave de idempotência já foi usada com outra requisição.',
  'errors.idempotency_in_progress': 'Esta requisição ainda está em processamento.',
  'errors.invitation_invalid': 'Este convite expirou ou não é mais válido.',
  'errors.token_invalid': 'Este link expirou ou não é mais válido.',
  'errors.password_weak': 'Escolha uma senha mais forte: pelo menos 12 caracteres, sem dados pessoais.',
  'errors.cannot_grant': 'Você só pode conceder permissões que possui, dentro dos escopos que possui.',
  'errors.cannot_grant_self': 'Você não pode alterar as próprias permissões.',
  'errors.last_factor': 'Mantenha ao menos um segundo fator ativo.',
  'errors.plan_unavailable': 'Este plano não está disponível.',
  'errors.promo_invalid': 'Este código promocional não é válido para esta compra.',
  'errors.spend_paused': 'Gastos pausados pelo Founder. Nada que gera custo pode começar agora.',
  'errors.spend_limit_reached': 'O limite de gastos foi atingido.',
  'errors.ai_not_allowed': 'A IA não pode propor esta ação.',
  'errors.proposal_not_pending': 'Esta proposta já foi decidida.',
  'errors.rate_limited': 'Muitas tentativas. Aguarde um pouco e tente novamente.',
  'errors.payment_provider_not_connected': 'O provedor de pagamentos ainda não está conectado.',
  'errors.device_mismatch': 'Este token pertence a outro dispositivo.',
  'errors.unsupported': 'Operação não suportada.',
  'errors.internal_error': 'Algo deu errado do nosso lado. A equipe já foi avisada.',
  'errors.service_unavailable': 'Serviço temporariamente indisponível.',
  // Build 2 (clinic and platform)
  'errors.upload_expired': 'O envio expirou. Ele será reiniciado.',
  'errors.checksum_mismatch': 'O arquivo chegou corrompido. Ele será enviado de novo.',
  'errors.file_too_large': 'O arquivo passa do tamanho permitido.',
  'errors.content_type_not_allowed': 'Este tipo de arquivo não é aceito aqui.',
  'errors.file_not_ready': 'O arquivo ainda está sendo verificado. Tente em instantes.',
  'errors.file_rejected': 'O arquivo foi recusado pela verificação de segurança.',
  'errors.consent_required': 'O consentimento do paciente não está registrado.',
  'errors.ai_unavailable': 'A IA está indisponível no momento.',
  'errors.ai_refused': 'A IA não pôde responder a este pedido.',
  'errors.record_signed': 'Este registro já foi assinado e não pode ser alterado. Faça um adendo.',
  'errors.insufficient_stock': 'Não há estoque suficiente neste lote.',
  'errors.lot_expired': 'Este lote está vencido.',
  'errors.schedule_conflict': 'Este horário conflita com outro agendamento.',
  'errors.invalid_state': 'Esta ação não é possível no estado atual.',
  'errors.otp_invalid': 'Código inválido ou expirado.',
  'errors.link_expired': 'Este link expirou.',
  'errors.link_revoked': 'Este link foi revogado.',
  'errors.acknowledgement_required': 'Confirme que leu os alertas antes de continuar.',
  'errors.channel_not_connected': 'O canal de mensagens não está conectado.',
  'errors.messaging_window_closed': 'Fora da janela de 24 horas: use um modelo aprovado.',
  'errors.signature_failed': 'A assinatura não pôde ser concluída. Tente novamente.',
  'errors.provider_error': 'O serviço externo não respondeu como esperado.',
  'errors.webhook_invalid': 'Assinatura do webhook inválida.',

  // Validation messages
  'validation.required': 'Campo obrigatório.',
  'validation.cpf': 'CPF inválido.',
  'validation.cnpj': 'CNPJ inválido.',
  'validation.phone': 'Telefone inválido.',
  'validation.cep': 'CEP inválido.',
  'validation.email': 'E-mail inválido.',

  // Common
  'common.saved': 'Alterações salvas',
  'common.coming_soon': 'Em breve',
  'common.simulation_label': 'simulação ilustrativa',
  'common.estimated_label': 'projeção estimada e educacional',

  // E-mails
  'email.invitation.subject': 'Convite para {organization} no {brand}',
  'email.invitation.body':
    'Olá{nameSuffix},\n\n{inviter} convidou você para a equipe de {organization} no {brand}.\n\nAceite o convite pelo link abaixo (válido até {expires}):\n{link}\n\nSe você não esperava este convite, ignore esta mensagem.',
  'email.invitation.platform': 'equipe da plataforma',
  'email.password_reset.subject': 'Redefinição de senha · {brand}',
  'email.password_reset.body':
    'Recebemos um pedido para redefinir sua senha no {brand}.\n\nUse o link abaixo nos próximos {minutes} minutos. Você também vai precisar do seu segundo fator.\n{link}\n\nSe não foi você, ignore este e-mail: sua senha continua a mesma.',
  'email.security.subject': 'Alteração de segurança na sua conta · {brand}',
  'email.security.body':
    'Uma alteração de segurança foi feita na sua conta do {brand}: {change}.\nQuando: {when}\nDe onde: {where}\n\nSe não foi você, entre em contato com o suporte imediatamente.',
  'email.security.change.totp_enabled': 'aplicativo autenticador ativado',
  'email.security.change.totp_removed': 'aplicativo autenticador removido',
  'email.security.change.passkey_added': 'nova passkey adicionada',
  'email.security.change.passkey_removed': 'passkey removida',
  'email.security.change.recovery_regenerated': 'novos códigos de recuperação gerados',
  'email.security.change.password_changed': 'senha alterada',
  'email.security.change.mfa_reset': 'segundo fator redefinido pela equipe da plataforma',

  // Permission catalog: modules
  'permissions.module.account': 'Minha conta',
  'permissions.module.team': 'Equipe e permissões',
  'permissions.module.org': 'Organização e unidades',
  'permissions.module.billing': 'Assinatura',
  'permissions.module.spend': 'Gastos',
  'permissions.module.ai': 'Inteligência artificial',
  'permissions.module.platform': 'Plataforma (Founder)',

  // Scopes
  'scopes.platform': 'Plataforma',
  'scopes.organization': 'Organização',
  'scopes.clinic': 'Unidade',
  'scopes.own': 'Somente os próprios',

  // Audit outcome
  'audit.outcome.success': 'Concluído',
  'audit.outcome.denied': 'Negado',
  'audit.outcome.failure': 'Falhou',
} as const;

export type MessageKey = keyof typeof ptBR | PermissionMessageKey | ActionMessageKey | EntitlementMessageKey;

// Generated families: descriptions of permissions, actions and entitlements are defined
// next to their definitions (packages/core/src/**/catalog.ts) and merged at runtime.
export type PermissionMessageKey = `permissions.${string}`;
export type ActionMessageKey = `actions.${string}`;
export type EntitlementMessageKey = `entitlements.${string}`;
