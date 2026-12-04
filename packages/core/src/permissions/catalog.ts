import { L, registerMessages, type LocalizedText } from '../i18n/index';
import { BUILD2_PERMISSIONS, BUILD2_ROLE_ADDITIONS } from './catalog-build2';

/**
 * The permission catalog: every permission in the system, defined once.
 * Keys are `module.resource.action`. Default deny: nobody holds anything unless granted,
 * except the self-service permissions every signed-in person has over their own account.
 * Synchronised into the `permissions` table on deploy (soft-deleting retired keys).
 */
export const SCOPE_TYPES = ['platform', 'organization', 'clinic', 'own'] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

export interface PermissionDefinition {
  readonly key: string;
  readonly allowedScopes: readonly ScopeType[];
  /** Requires a recent step-up re-authentication. */
  readonly sensitive: boolean;
  /** Implicitly held by every signed-in person over their own account; cannot be granted. */
  readonly selfService: boolean;
  readonly label: LocalizedText;
}

const P = 'platform' as const;
const O = 'organization' as const;
const C = 'clinic' as const;
const OWN = 'own' as const;

export type Def = [key: string, scopes: readonly ScopeType[], label: LocalizedText, flags?: { sensitive?: boolean; selfService?: boolean }];

const DEFS: Def[] = [
  // Account (self-service)
  ['account.profile.read', [OWN], L('Ver o próprio perfil', 'View own profile', 'Ver el propio perfil'), { selfService: true }],
  ['account.profile.update', [OWN], L('Editar o próprio perfil', 'Edit own profile', 'Editar el propio perfil'), { selfService: true }],
  ['account.security.manage', [OWN], L('Gerenciar a própria segurança (senha, 2FA, passkeys)', 'Manage own security (password, 2FA, passkeys)', 'Gestionar la propia seguridad (contraseña, 2FA, passkeys)'), { selfService: true }],
  ['account.session.manage', [OWN], L('Gerenciar as próprias sessões e dispositivos', 'Manage own sessions and devices', 'Gestionar las propias sesiones y dispositivos'), { selfService: true }],

  // Team and permissions
  ['team.member.read', [P, O, C], L('Ver membros da equipe', 'View team members', 'Ver miembros del equipo')],
  ['team.member.invite', [P, O, C], L('Convidar membros', 'Invite members', 'Invitar miembros')],
  ['team.member.update', [P, O, C], L('Editar membros (função, unidades, suspensão)', 'Edit members (title, units, suspension)', 'Editar miembros (función, unidades, suspensión)')],
  ['team.member.remove', [P, O], L('Remover e restaurar membros', 'Remove and restore members', 'Eliminar y restaurar miembros'), { sensitive: true }],
  ['team.invitation.read', [P, O, C], L('Ver convites', 'View invitations', 'Ver invitaciones')],
  ['team.invitation.revoke', [P, O, C], L('Revogar convites', 'Revoke invitations', 'Revocar invitaciones')],
  ['team.role.read', [P, O], L('Ver funções (modelos)', 'View roles (templates)', 'Ver funciones (plantillas)')],
  ['team.role.manage', [P, O], L('Criar e editar funções (modelos)', 'Create and edit roles (templates)', 'Crear y editar funciones (plantillas)')],
  ['team.grant.read', [P, O, C], L('Ver permissões concedidas', 'View granted permissions', 'Ver permisos concedidos')],
  ['team.grant.manage', [P, O, C], L('Conceder e revogar permissões', 'Grant and revoke permissions', 'Conceder y revocar permisos'), { sensitive: true }],
  ['team.session.revoke', [P, O], L('Encerrar sessões de membros', 'Sign members out', 'Cerrar sesiones de miembros'), { sensitive: true }],

  // Organization and units
  ['org.organization.read', [P, O], L('Ver dados da organização', 'View organization details', 'Ver datos de la organización')],
  ['org.organization.update', [P, O], L('Editar dados da organização', 'Edit organization details', 'Editar datos de la organización')],
  ['org.clinic.read', [P, O, C], L('Ver unidades', 'View units', 'Ver unidades')],
  ['org.clinic.manage', [P, O], L('Criar, editar e arquivar unidades', 'Create, edit and archive units', 'Crear, editar y archivar unidades')],
  ['org.audit.read', [P, O, C], L('Ver o registro de auditoria', 'View the audit log', 'Ver el registro de auditoría')],

  // Subscription and usage (the clinic's own view)
  ['billing.subscription.read', [P, O], L('Ver a assinatura', 'View the subscription', 'Ver la suscripción')],
  ['billing.entitlement.read', [P, O, C], L('Ver os recursos do plano', 'View plan features', 'Ver los recursos del plan')],
  ['spend.usage.read', [P, O], L('Ver consumo e gastos', 'View usage and spending', 'Ver consumo y gastos')],

  // AI
  ['ai.proposal.create', [P, O, C, OWN], L('Pedir propostas à IA', 'Ask the AI for proposals', 'Pedir propuestas a la IA')],
  ['ai.proposal.read', [P, O, C, OWN], L('Ver propostas da IA', 'View AI proposals', 'Ver propuestas de la IA')],

  // Platform (Founder console and platform team)
  ['platform.overview.read', [P], L('Ver a visão geral da plataforma', 'View the platform overview', 'Ver la visión general de la plataforma')],
  ['platform.organization.read', [P], L('Ver clínicas assinantes', 'View subscribing clinics', 'Ver clínicas suscriptoras')],
  ['platform.organization.manage', [P], L('Criar e suspender organizações', 'Create and suspend organizations', 'Crear y suspender organizaciones')],
  ['platform.user.read', [P], L('Ver contas de usuários', 'View user accounts', 'Ver cuentas de usuarios')],
  ['platform.user.manage', [P], L('Bloquear, desativar e redefinir 2FA de contas', 'Lock, disable and reset 2FA of accounts', 'Bloquear, desactivar y restablecer 2FA de cuentas'), { sensitive: true }],
  ['platform.plan.read', [P], L('Ver planos', 'View plans', 'Ver planes')],
  ['platform.plan.manage', [P], L('Criar, editar, duplicar, arquivar e restaurar planos', 'Create, edit, duplicate, archive and restore plans', 'Crear, editar, duplicar, archivar y restaurar planes')],
  ['platform.promo.read', [P], L('Ver códigos e links promocionais', 'View promo codes and links', 'Ver códigos y enlaces promocionales')],
  ['platform.promo.manage', [P], L('Gerenciar códigos e links promocionais', 'Manage promo codes and links', 'Gestionar códigos y enlaces promocionales')],
  ['platform.subscription.read', [P], L('Ver assinaturas das clínicas', 'View clinic subscriptions', 'Ver suscripciones de las clínicas')],
  ['platform.subscription.manage', [P], L('Gerenciar assinaturas das clínicas', 'Manage clinic subscriptions', 'Gestionar suscripciones de las clínicas'), { sensitive: true }],
  ['platform.usage_price.read', [P], L('Ver preços de uso', 'View usage prices', 'Ver precios de uso')],
  ['platform.usage_price.manage', [P], L('Definir preços de uso', 'Set usage prices', 'Definir precios de uso'), { sensitive: true }],
  ['platform.spend.read', [P], L('Ver o livro de gastos', 'View the spend ledger', 'Ver el libro de gastos')],
  ['platform.spend_limit.manage', [P], L('Definir limites de gastos', 'Set spending limits', 'Definir límites de gastos'), { sensitive: true }],
  ['platform.kill_switch.manage', [P], L('Pausar e retomar gastos (kill switch)', 'Pause and resume spending (kill switch)', 'Pausar y reanudar gastos (kill switch)'), { sensitive: true }],
  ['platform.audit.read', [P], L('Ver a auditoria da plataforma', 'View the platform audit log', 'Ver la auditoría de la plataforma')],
  ['platform.flag.manage', [P], L('Gerenciar feature flags e configurações', 'Manage feature flags and settings', 'Gestionar feature flags y configuraciones')],

  // Build 2: clinic modules and the platform layer (catalog-build2.ts)
  ...BUILD2_PERMISSIONS,
  // ── Build 4: countries, payments, subscription charging, growth and network ─────────
  // Countries
  ['reference.country.read', [OWN], L('Consultar países, formatos e validações', 'Look up countries, formats and validations', 'Consultar países, formatos y validaciones'), { selfService: true }],
  ['platform.country.read', [P], L('Ver países e suas configurações de venda', 'View countries and their sale settings', 'Ver países y su configuración de venta')],
  ['platform.country.manage', [P], L('Configurar países, preços por país e ligar vendas', 'Configure countries, country prices and switch sales on', 'Configurar países, precios por país y activar ventas'), { sensitive: true }],
  // Payments (provider-agnostic layer)
  ['platform.payment_provider.read', [P], L('Ver provedores de pagamento', 'View payment providers', 'Ver proveedores de pago')],
  ['platform.payment.read', [P], L('Ver pagamentos, estornos e disputas da plataforma', 'View platform payments, refunds and disputes', 'Ver pagos, reembolsos y disputas de la plataforma')],
  ['platform.payment.manage', [P], L('Conciliar pagamentos e reprocessar notificações', 'Reconcile payments and replay notifications', 'Conciliar pagos y reprocesar notificaciones'), { sensitive: true }],
  ['payments.account.read', [P, O], L('Ver a conta de recebimento da clínica', 'View the clinic’s receiving account', 'Ver la cuenta de cobro de la clínica')],
  ['payments.account.manage', [P, O], L('Conectar e desconectar a conta de recebimento', 'Connect and disconnect the receiving account', 'Conectar y desconectar la cuenta de cobro'), { sensitive: true }],
  ['payments.charge.read', [P, O, C], L('Ver cobranças de pacientes', 'View patient charges', 'Ver cobros a pacientes')],
  ['payments.charge.create', [P, O, C], L('Criar cobranças e links de pagamento', 'Create charges and payment links', 'Crear cobros y enlaces de pago')],
  ['payments.charge.cancel', [P, O, C], L('Cancelar cobranças pendentes', 'Cancel pending charges', 'Cancelar cobros pendientes')],
  ['payments.charge.refund', [P, O, C], L('Estornar pagamentos de pacientes', 'Refund patient payments', 'Reembolsar pagos de pacientes'), { sensitive: true }],
  ['payments.dispute.read', [P, O], L('Ver disputas e chargebacks', 'View disputes and chargebacks', 'Ver disputas y contracargos')],
  ['payments.dispute.manage', [P, O], L('Responder disputas e chargebacks', 'Respond to disputes and chargebacks', 'Responder disputas y contracargos')],
  ['payments.payout.read', [P, O], L('Ver repasses recebidos pela clínica', 'View payouts received by the clinic', 'Ver liquidaciones recibidas por la clínica')],
  // Subscription charging
  ['billing.invoice.read', [P, O], L('Ver faturas e recibos da assinatura', 'View subscription invoices and receipts', 'Ver facturas y recibos de la suscripción')],
  ['billing.checkout.create', [P, O], L('Assinar e pagar o plano', 'Subscribe and pay for the plan', 'Suscribirse y pagar el plan'), { sensitive: true }],
  ['billing.subscription.manage', [P, O], L('Trocar ou cancelar o plano da organização', 'Change or cancel the organization’s plan', 'Cambiar o cancelar el plan de la organización'), { sensitive: true }],
  ['platform.invoice.read', [P], L('Ver faturas de todas as clínicas', 'View every clinic’s invoices', 'Ver facturas de todas las clínicas')],
  ['platform.invoice.manage', [P], L('Anular, reemitir e baixar faturas manualmente', 'Void, reissue and settle invoices manually', 'Anular, reemitir y saldar facturas manualmente'), { sensitive: true }],
  ['platform.dunning.manage', [P], L('Definir regras de cobrança, carência e suspensão', 'Set dunning, grace and suspension rules', 'Definir reglas de cobro, gracia y suspensión'), { sensitive: true }],
  // Partners and affiliates
  ['platform.partner.read', [P], L('Ver parceiros e afiliados', 'View partners and affiliates', 'Ver socios y afiliados')],
  ['platform.partner.manage', [P], L('Cadastrar e gerenciar parceiros e afiliados', 'Register and manage partners and affiliates', 'Registrar y gestionar socios y afiliados')],
  ['platform.commission.read', [P], L('Ver comissões', 'View commissions', 'Ver comisiones')],
  ['platform.commission.manage', [P], L('Definir regras de comissão e ajustar o livro de comissões', 'Set commission rules and adjust the commission ledger', 'Definir reglas de comisión y ajustar el libro de comisiones'), { sensitive: true }],
  ['platform.payout.read', [P], L('Ver repasses a parceiros, afiliados e agentes', 'View payouts to partners, affiliates and agents', 'Ver pagos a socios, afiliados y agentes')],
  ['platform.payout.approve', [P], L('Aprovar e enviar repasses', 'Approve and send payouts', 'Aprobar y enviar pagos'), { sensitive: true }],
  ['partner.portal.use', [OWN], L('Usar o próprio portal de parceiro (links, ganhos, repasses, dados fiscais)', 'Use one’s own partner portal (links, earnings, payouts, tax data)', 'Usar el propio portal de socio (enlaces, ganancias, pagos, datos fiscales)'), { selfService: true }],
  // Sales agents and workers
  ['platform.agent.read', [P], L('Ver agentes, trabalhadores e desempenho', 'View agents, workers and performance', 'Ver agentes, trabajadores y desempeño')],
  ['platform.agent.manage', [P], L('Gerenciar agentes, metas e acessos temporários', 'Manage agents, targets and temporary access', 'Gestionar agentes, metas y accesos temporales'), { sensitive: true }],
  ['platform.lead.read', [P], L('Ver todos os leads e o funil', 'View every lead and the pipeline', 'Ver todos los leads y el embudo')],
  ['platform.lead.manage', [P], L('Atribuir, importar e editar qualquer lead', 'Assign, import and edit any lead', 'Asignar, importar y editar cualquier lead')],
  ['sales.lead.work', [P], L('Trabalhar os próprios leads (demos, testes, conversões)', 'Work one’s own leads (demos, trials, conversions)', 'Trabajar los propios leads (demos, pruebas, conversiones)')],
  ['sales.payout.manage_own', [P], L('Cadastrar os próprios dados de repasse (dados fiscais, Pix, conta Stripe) e ver os próprios repasses', 'Register one’s own payout details (tax data, Pix, Stripe account) and view one’s own payouts', 'Registrar los propios datos de pago (datos fiscales, Pix, cuenta Stripe) y ver los propios pagos'), { sensitive: true }],
  ['platform.agent_payout.manage', [P], L('Gerenciar os dados de repasse dos agentes (dados fiscais e chave Pix)', 'Manage agents’ payout details (tax data and Pix key)', 'Gestionar los datos de pago de los agentes (datos fiscales y clave Pix)'), { sensitive: true }],
  ['platform.queue.read', [P], L('Ver filas de trabalho e SLAs', 'View work queues and SLAs', 'Ver colas de trabajo y SLA')],
  ['platform.queue.manage', [P], L('Configurar filas de trabalho e SLAs', 'Configure work queues and SLAs', 'Configurar colas de trabajo y SLA')],
  // Support center and help
  ['support.ticket.read', [P, O, C], L('Ver os chamados de suporte da clínica', 'View the clinic’s support tickets', 'Ver las solicitudes de soporte de la clínica')],
  ['support.ticket.create', [P, O, C], L('Abrir chamados e responder ao suporte', 'Open tickets and reply to support', 'Abrir solicitudes y responder al soporte')],
  ['files.support_attachment.upload', [P, O, C], L('Anexar arquivos aos chamados de suporte', 'Attach files to support tickets', 'Adjuntar archivos a las solicitudes de soporte')],
  ['files.support_attachment.read', [P, O, C], L('Ver os anexos dos chamados de suporte', 'View support ticket attachments', 'Ver los adjuntos de las solicitudes de soporte')],
  ['help.article.read', [OWN], L('Ler a central de ajuda', 'Read the help center', 'Leer el centro de ayuda'), { selfService: true }],
  ['platform.ticket.read', [P], L('Ver a fila de atendimento', 'View the support queue', 'Ver la cola de atención')],
  ['platform.ticket.reply', [P], L('Responder chamados', 'Reply to tickets', 'Responder solicitudes')],
  ['platform.ticket.manage', [P], L('Atribuir, escalar e encerrar chamados', 'Assign, escalate and close tickets', 'Asignar, escalar y cerrar solicitudes')],
  ['platform.macro.manage', [P], L('Gerenciar macros e categorias de suporte', 'Manage support macros and categories', 'Gestionar macros y categorías de soporte')],
  ['platform.kb.manage', [P], L('Escrever e publicar artigos de ajuda', 'Write and publish help articles', 'Escribir y publicar artículos de ayuda')],
  // Pre-marketing and waitlist
  ['platform.site.read', [P], L('Ver a página de pré-lançamento e a lista de espera', 'View the pre-launch page and the waitlist', 'Ver la página de prelanzamiento y la lista de espera')],
  ['platform.site.manage', [P], L('Editar a página de pré-lançamento por país', 'Edit the pre-launch page per country', 'Editar la página de prelanzamiento por país')],
  ['platform.waitlist.manage', [P], L('Gerenciar a lista de espera (convites, exportação, remoções)', 'Manage the waitlist (invitations, export, removals)', 'Gestionar la lista de espera (invitaciones, exportación, bajas)'), { sensitive: true }],
  // ── Build 3B · 3D Studio, Face AI, Photo AI, AR mirror, scans, anatomy packs ──────────
  ['face3d.reconstruction.read', [P, O, C, OWN], L('Ver rostos 3D e seus resultados', 'View 3D faces and their results', 'Ver rostros 3D y sus resultados')],
  ['face3d.reconstruction.create', [O, C, OWN], L('Processar rostos 3D (fotos ou escaneamento; gera custo)', 'Process 3D faces (photos or scan; incurs cost)', 'Procesar rostros 3D (fotos o escaneo; genera costo)')],
  ['face3d.reconstruction.cancel', [O, C, OWN], L('Cancelar o processamento 3D', 'Cancel 3D processing', 'Cancelar el procesamiento 3D')],
  ['face3d.reconstruction.delete', [O, C], L('Excluir e restaurar rostos 3D (pedidos LGPD)', 'Delete and restore 3D faces (data-protection requests)', 'Eliminar y restaurar rostros 3D (solicitudes de protección de datos)'), { sensitive: true }],
  ['face3d.reconstruction.export', [O, C], L('Exportar dados biométricos 3D (LGPD)', 'Export 3D biometric data (data protection)', 'Exportar datos biométricos 3D (protección de datos)'), { sensitive: true }],
  ['face3d.scan.capture', [O, C, OWN], L('Escanear e enviar rostos 3D (iPhone e iPad)', 'Scan and upload 3D faces (iPhone and iPad)', 'Escanear y enviar rostros 3D (iPhone e iPad)')],
  ['face3d.builtin.read', [P, O, C, OWN], L('Usar os modelos 3D de referência', 'Use the reference 3D models', 'Usar los modelos 3D de referencia')],
  ['face3d.map.read', [O, C, OWN], L('Ver o Smart Face Map (pontos planejados)', 'View the Smart Face Map (planned points)', 'Ver el Smart Face Map (puntos planificados)')],
  ['face3d.map.manage', [O, C, OWN], L('Planejar pontos no Smart Face Map', 'Plan points on the Smart Face Map', 'Planificar puntos en el Smart Face Map')],
  ['face3d.evolution.read', [O, C, OWN], L('Ver a Beauty Evolution (comparação 3D)', 'View Beauty Evolution (3D comparison)', 'Ver la Beauty Evolution (comparación 3D)')],
  ['face3d.ar_mirror.use', [O, C, OWN], L('Usar o espelho AR ao vivo', 'Use the live AR mirror', 'Usar el espejo AR en vivo')],
  ['face3d.ar_mirror.record', [O, C, OWN], L('Gravar explicações no espelho AR', 'Record explanations in the AR mirror', 'Grabar explicaciones en el espejo AR')],
  ['face_ai.analysis.read', [O, C, OWN], L('Ver análises da Face AI', 'View Face AI analyses', 'Ver análisis de la Face AI')],
  ['face_ai.analysis.create', [O, C, OWN], L('Rodar análises da Face AI (gera custo)', 'Run Face AI analyses (incurs cost)', 'Ejecutar análisis de la Face AI (genera costo)')],
  ['face_ai.photo.check', [O, C, OWN], L('Verificar e alinhar fotos padronizadas (Photo AI)', 'Check and align standardized photos (Photo AI)', 'Verificar y alinear fotos estandarizadas (Photo AI)')],
  ['platform.face_engine.read', [P], L('Ver o motor 3D (fila, limites, estado)', 'View the 3D engine (queue, limits, state)', 'Ver el motor 3D (cola, límites, estado)')],
  ['platform.face_engine.manage', [P], L('Pausar o motor 3D e parar processamentos', 'Pause the 3D engine and stop processing', 'Pausar el motor 3D y detener procesamientos'), { sensitive: true }],
  ['platform.face_pack.read', [P], L('Ver pacotes de anatomia e modelos 3D', 'View anatomy packs and 3D models', 'Ver paquetes de anatomía y modelos 3D')],
  ['platform.face_pack.manage', [P], L('Enviar, verificar, instalar e retirar pacotes licenciados', 'Upload, verify, install and retire licensed packs', 'Subir, verificar, instalar y retirar paquetes con licencia'), { sensitive: true }],
];

export const PERMISSIONS: readonly PermissionDefinition[] = DEFS.map(([key, allowedScopes, label, flags]) => ({
  key,
  allowedScopes,
  label,
  sensitive: flags?.sensitive ?? false,
  selfService: flags?.selfService ?? false,
}));

export const PERMISSION_KEYS = new Set(PERMISSIONS.map((p) => p.key));
const BY_KEY = new Map(PERMISSIONS.map((p) => [p.key, p]));

export function permissionDefinition(key: string): PermissionDefinition | undefined {
  return BY_KEY.get(key);
}

export function splitPermissionKey(key: string): { module: string; resource: string; action: string } {
  const [module = '', resource = '', action = ''] = key.split('.');
  return { module, resource, action };
}

registerMessages(Object.fromEntries(PERMISSIONS.map((p) => [`permissions.${p.key}`, p.label])));

// ── Role templates ────────────────────────────────────────────────────────────────
export interface RoleTemplate {
  readonly systemKey: string;
  readonly space: 'organization' | 'platform';
  readonly name: LocalizedText;
  readonly description: LocalizedText;
  readonly permissions: readonly { key: string; scope: ScopeType }[];
}

const all = (keys: string[], scope: ScopeType) => keys.map((key) => ({ key, scope }));

// ── Build 3B · default grants of the 3D and Face AI modules in the role templates ─────
/** Professionals plan, scan, analyse and explain at their unit; reconstructions they start are theirs. */
const FACE3D_PROFESSIONAL = all(
  ['face3d.reconstruction.read', 'face3d.reconstruction.create', 'face3d.reconstruction.cancel', 'face3d.scan.capture', 'face3d.builtin.read', 'face3d.map.read', 'face3d.map.manage', 'face3d.evolution.read', 'face3d.ar_mirror.use', 'face3d.ar_mirror.record', 'face_ai.analysis.read', 'face_ai.analysis.create', 'face_ai.photo.check'],
  'clinic',
);
const FACE3D_UNIT_MANAGER = all(['face3d.reconstruction.read', 'face3d.builtin.read', 'face3d.map.read', 'face3d.evolution.read', 'face_ai.analysis.read'], 'clinic');

const ORG_FULL = PERMISSIONS.filter((p) => !p.selfService && p.allowedScopes.includes('organization')).map((p) => p.key);

/** Default templates created for every new organization (and the platform team); all editable. */
const BASE_ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    systemKey: 'owner',
    space: 'organization',
    name: L('Proprietário(a)', 'Owner', 'Propietario(a)'),
    description: L('Acesso completo à organização e a todas as unidades.', 'Full access to the organization and every unit.', 'Acceso completo a la organización y a todas las unidades.'),
    permissions: all(ORG_FULL, 'organization'),
  },
  {
    systemKey: 'unit_manager',
    space: 'organization',
    name: L('Gerente da unidade', 'Unit manager', 'Gerente de la unidad'),
    description: L('Equipe e permissões da própria unidade.', 'Team and permissions of their unit.', 'Equipo y permisos de su unidad.'),
    permissions: all(
      ['team.member.read', 'team.member.invite', 'team.member.update', 'team.invitation.read', 'team.invitation.revoke', 'team.grant.read', 'team.grant.manage', 'org.clinic.read', 'org.audit.read', 'billing.entitlement.read', 'ai.proposal.create', 'ai.proposal.read'],
      'clinic',
    ).concat(FACE3D_UNIT_MANAGER),
  },
  {
    systemKey: 'professional',
    space: 'organization',
    name: L('Profissional', 'Professional', 'Profesional'),
    description: L('Dentistas, médicos, biomédicos e outros profissionais.', 'Dentists, doctors, biomedical scientists and other professionals.', 'Dentistas, médicos, biomédicos y otros profesionales.'),
    permissions: [
      ...all(['team.member.read', 'org.clinic.read', 'billing.entitlement.read'], 'clinic'),
      ...all(['ai.proposal.create', 'ai.proposal.read'], 'own'),
      ...FACE3D_PROFESSIONAL,
    ],
  },
  {
    systemKey: 'reception',
    space: 'organization',
    name: L('Recepção e secretaria', 'Reception and front desk', 'Recepción y secretaría'),
    description: L('Atendimento, agenda e mensagens da unidade.', 'Front desk, schedule and messages of the unit.', 'Atención, agenda y mensajes de la unidad.'),
    permissions: [
      ...all(['team.member.read', 'org.clinic.read', 'billing.entitlement.read'], 'clinic'),
      ...all(['ai.proposal.create', 'ai.proposal.read'], 'own'),
    ],
  },
  {
    systemKey: 'finance',
    space: 'organization',
    name: L('Financeiro', 'Finance', 'Finanzas'),
    description: L('Assinatura, consumo e gastos da organização.', 'Subscription, usage and spending of the organization.', 'Suscripción, consumo y gastos de la organización.'),
    permissions: all(['org.organization.read', 'org.clinic.read', 'billing.subscription.read', 'billing.entitlement.read', 'spend.usage.read'], 'organization'),
  },
  {
    systemKey: 'platform_admin',
    space: 'platform',
    name: L('Gerente da plataforma', 'Platform manager', 'Gerente de la plataforma'),
    description: L('Opera clínicas, planos e a equipe da plataforma.', 'Runs clinics, plans and the platform team.', 'Opera clínicas, planes y el equipo de la plataforma.'),
    permissions: all(
      PERMISSIONS.filter((p) => p.allowedScopes.includes('platform') && !['platform.kill_switch.manage', 'platform.usage_price.manage', 'platform.spend_limit.manage'].includes(p.key)).map((p) => p.key),
      'platform',
    ),
  },
  {
    systemKey: 'platform_support',
    space: 'platform',
    name: L('Suporte', 'Support', 'Soporte'),
    description: L('Atende clínicas: vê contas, assinaturas e auditoria.', 'Helps clinics: sees accounts, subscriptions and the audit log.', 'Atiende clínicas: ve cuentas, suscripciones y auditoría.'),
    permissions: all(['platform.organization.read', 'platform.user.read', 'platform.subscription.read', 'platform.audit.read', 'team.member.read', 'org.organization.read', 'org.clinic.read'], 'platform'),
  },
  {
    systemKey: 'platform_sales',
    space: 'platform',
    name: L('Agente de vendas', 'Sales agent', 'Agente de ventas'),
    description: L('Vê planos e promoções e acompanha clínicas.', 'Sees plans and promotions and follows clinics.', 'Ve planes y promociones y acompaña clínicas.'),
    permissions: all(['platform.plan.read', 'platform.promo.read', 'platform.organization.read', 'platform.subscription.read'], 'platform'),
  },
];

/** Each build adds its permissions to the default templates in its own block. */
const ROLE_ADDITIONS: readonly Readonly<Record<string, readonly { key: string; scope: ScopeType }[]>>[] = [BUILD2_ROLE_ADDITIONS];

/** Default templates created for every new organization (and the platform team); all editable. */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = BASE_ROLE_TEMPLATES.map((t) => ({
  ...t,
  permissions: [...t.permissions, ...ROLE_ADDITIONS.flatMap((a) => a[t.systemKey] ?? [])],
}));

/** Module-load invariant: every template permission exists and allows the template's scope. */
export function validateRoleTemplates(templates: readonly RoleTemplate[]): void {
  for (const template of templates) {
    for (const p of template.permissions) {
      const def = BY_KEY.get(p.key);
      if (!def) throw new Error(`role template ${template.systemKey}: unknown permission ${p.key}`);
      if (!def.allowedScopes.includes(p.scope)) {
        throw new Error(`role template ${template.systemKey}: ${p.key} does not allow scope ${p.scope}`);
      }
    }
  }
}

validateRoleTemplates(ROLE_TEMPLATES);
