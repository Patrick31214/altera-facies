/**
 * Development data for the support center (Build 4): categories, SLA targets, macros, a few
 * help-center articles in pt-BR/en/es, and the platform support member on the support roster.
 * Called by seed.ts; development only.
 */
type Run = <T>(id: string, input: unknown, tenant?: { orgId?: string | null; clinicId?: string | null }) => Promise<T>;

const L3 = (pt: string, en: string, es: string) => ({ 'pt-BR': pt, en, es });

export async function seedSupport(run: Run, supportUserId: string | null): Promise<void> {
  const categories: [string, ReturnType<typeof L3>, 'low' | 'normal' | 'high' | 'urgent'][] = [
    ['conta-e-acesso', L3('Conta e acesso', 'Account and access', 'Cuenta y acceso'), 'high'],
    ['assinatura-e-cobranca', L3('Assinatura e cobrança', 'Subscription and billing', 'Suscripción y cobro'), 'normal'],
    ['estudio-3d', L3('Estúdio 3D e Face AI', '3D Studio and Face AI', 'Estudio 3D y Face AI'), 'normal'],
    ['whatsapp', L3('WhatsApp e mensagens', 'WhatsApp and messages', 'WhatsApp y mensajes'), 'high'],
    ['agenda-e-pacientes', L3('Agenda e pacientes', 'Schedule and patients', 'Agenda y pacientes'), 'normal'],
    ['outros', L3('Outros assuntos', 'Other topics', 'Otros temas'), 'low'],
  ];
  const ids = new Map<string, string>();
  for (const [i, [key, name, defaultPriority]] of categories.entries()) {
    const c = await run<{ id: string }>('platform.support_category.save', { key, name, defaultPriority, displayOrder: i + 1 });
    ids.set(key, c.id);
  }
  await run('platform.support.settings_save', {
    sla: [
      { priority: 'urgent', firstResponseMinutes: 15, resolutionMinutes: 240, businessHours: false },
      { priority: 'high', firstResponseMinutes: 60, resolutionMinutes: 480, businessHours: false },
      { priority: 'normal', firstResponseMinutes: 240, resolutionMinutes: 1440, businessHours: true },
      { priority: 'low', firstResponseMinutes: 1440, resolutionMinutes: 4320, businessHours: true },
    ],
    config: { assignment: 'round_robin', autoEscalate: true, autoSuggestOnNewTicket: false, reopenWindowDays: 7 },
  });
  const macros: [string, string, 'pending_customer' | 'resolved' | null][] = [
    ['Saudação', 'Olá, {{customer_name}}! Aqui é {{agent_name}}, do suporte. Já estou olhando o chamado #{{ticket_number}}.', null],
    ['Pedir print da tela', 'Pode nos enviar um print da tela onde aparece o problema? Assim conseguimos resolver mais rápido.', 'pending_customer'],
    ['Resolvido', 'Pronto, {{customer_name}}! O problema foi resolvido. Se precisar, é só responder por aqui.', 'resolved'],
  ];
  for (const [name, body, setStatus] of macros) await run('platform.macro.save', { name, body, setStatus });
  const articles: { slug: string; cat: string; pos: number; pt: [string, string, string]; en?: [string, string, string]; es?: [string, string, string] }[] = [
    {
      slug: 'ativar-verificacao-em-duas-etapas',
      cat: 'conta-e-acesso',
      pos: 1,
      pt: ['Ativar a verificação em duas etapas', 'Aplicativo autenticador, passkeys e códigos de recuperação.', 'Todas as contas usam verificação em duas etapas. Em Conta › Segurança, adicione um aplicativo autenticador ou uma passkey e guarde os códigos de recuperação em lugar seguro.'],
      en: ['Turn on two-step verification', 'Authenticator app, passkeys and recovery codes.', 'Every account uses two-step verification. In Account › Security, add an authenticator app or a passkey and keep your recovery codes somewhere safe.'],
      es: ['Activar la verificación en dos pasos', 'Aplicación autenticadora, passkeys y códigos de recuperación.', 'Todas las cuentas usan verificación en dos pasos. En Cuenta › Seguridad, añada una aplicación autenticadora o una passkey y guarde los códigos de recuperación en un lugar seguro.'],
    },
    {
      slug: 'convidar-a-equipe',
      cat: 'conta-e-acesso',
      pos: 2,
      pt: ['Convidar a equipe e definir permissões', 'Funções, unidades e permissões por pessoa.', 'Em Equipe › Convidar, informe o e-mail, a função e as unidades. Você só pode conceder as permissões que você mesmo tem.'],
    },
    {
      slug: 'trocar-plano-ou-cartao',
      cat: 'assinatura-e-cobranca',
      pos: 1,
      pt: ['Trocar o plano ou a forma de pagamento', 'Planos, faturas e recibos da clínica.', 'A assinatura mostra o plano, as faturas e os recibos. Para trocar o plano ou o cartão, abra Assinatura e escolha a opção desejada.'],
    },
    {
      slug: 'whatsapp-numero-pendente',
      cat: 'whatsapp',
      pos: 2,
      pt: ['Número do WhatsApp pendente', 'Por que o número fica pendente ao conectar.', 'Ao conectar o número próprio, a Meta precisa verificar a empresa. Até a verificação terminar, o número aparece como pendente. Envie os documentos pedidos pela Meta; costuma levar alguns minutos.'],
      en: ['WhatsApp number pending', 'Why the number stays pending when connecting.', 'When you connect your own number, Meta must verify the business. Until it does, the number shows as pending. Send the documents Meta asks for; it usually takes a few minutes.'],
    },
    {
      slug: 'exportar-passaporte-pdf',
      cat: 'agenda-e-pacientes',
      pos: 1,
      pt: ['Exportar o passaporte do paciente em PDF', 'Histórico de procedimentos e lotes, para compartilhar.', 'No prontuário do paciente, abra Passaporte e use Exportar PDF. O arquivo traz o histórico de procedimentos com produtos e lotes.'],
    },
  ];
  for (const a of articles) {
    const created = await run<{ id: string }>('platform.kb.create', { slug: a.slug, categoryId: ids.get(a.cat), position: a.pos, title: a.pt[0], summary: a.pt[1], body: a.pt[2] });
    await run('platform.kb.publish', { articleId: created.id, locale: 'pt-BR' });
    for (const [locale, v] of [['en', a.en], ['es', a.es]] as const) {
      if (!v) continue;
      await run('platform.kb.save_draft', { articleId: created.id, locale, title: v[0], summary: v[1], body: v[2] });
      await run('platform.kb.publish', { articleId: created.id, locale });
    }
  }
  if (supportUserId) {
    for (const permissionKey of ['platform.ticket.read', 'platform.ticket.reply', 'platform.ticket.manage', 'platform.macro.manage', 'platform.kb.manage']) {
      await run('team.grant.create', { userId: supportUserId, permissionKey, scopeType: 'platform' });
    }
    await run('platform.support_agent.set', { userId: supportUserId, level: 'lead', status: 'available', maxOpen: 30 });
  }
}
