import {
  appendMessage,
  afterInbound,
  contactForPatient,
  conversationFor,
  runSystem,
  whatsAppConfig,
} from '@af/core';
import type { SeedContext } from './types';

/** WhatsApp (Cloud API) and the Secretary AI inbox: development data. */
export async function seed(ctx: SeedContext): Promise<void> {
  const { run, orgId, clinics, actors } = ctx;
  const centro = { orgId, clinicId: clinics.centro };
  const weekday: [string, string][] = [['08:00', '19:00']];
  await run(
    'messaging.settings.update',
    {
      assignmentMode: 'manual',
      slaFirstResponseMinutes: 15,
      slaEscalationMinutes: 30,
      escalationUserIds: [actors.unitManager.userId],
      openingHours: {
        mon: weekday,
        tue: weekday,
        wed: weekday,
        thu: weekday,
        fri: weekday,
        sat: [['08:00', '13:00']],
      },
      outsideHoursAckEnabled: true,
      outsideHoursAckText:
        'Olá! Recebemos sua mensagem fora do nosso horário de atendimento. Nossa equipe responde assim que abrirmos. Em caso de urgência após um procedimento, ligue para a clínica.',
      faqs: [
        {
          id: 'horario',
          question: 'Qual o horário de atendimento?',
          answer: 'Atendemos de segunda a sexta, das 8h às 19h, e aos sábados, das 8h às 13h.',
          keywords: ['horário', 'horario', 'que horas abre', 'que horas fecha'],
          autoAnswer: true,
        },
        {
          id: 'endereco',
          question: 'Qual o endereço?',
          answer:
            'Estamos na Rua Augusta, 1500, conjunto 42 — Consolação, São Paulo. Há estacionamento conveniado no prédio.',
          keywords: ['endereço', 'endereco', 'onde fica', 'localização'],
          autoAnswer: true,
        },
      ],
      emergencyPhone: '+5511940028922',
      addressText: 'Rua Augusta, 1500, conjunto 42 — Consolação, São Paulo',
      emailFallback: true,
      portalFallback: true,
    },
    centro,
    actors.owner,
  );
  for (const [title, body, icon, position] of [
    [
      'Remarcar',
      'Claro! Quais dias e horários ficam melhores para você? Vou verificar a agenda.',
      'CalendarBlank',
      0,
    ],
    [
      'Localização',
      'Estamos na Rua Augusta, 1500, conjunto 42 — Consolação, São Paulo. Há estacionamento conveniado no prédio.',
      'MapPin',
      1,
    ],
    [
      'Termo',
      'Vou enviar o termo de consentimento para você assinar pelo celular antes da consulta.',
      'FileText',
      2,
    ],
    ['Link Pix', 'Vou gerar o link de pagamento por Pix e envio aqui em seguida.', 'CurrencyCircleDollar', 3],
  ] as const) {
    await run('messaging.quick_replies.create', { title, body, icon, position }, centro, actors.unitManager);
  }
  // The platform's shared number, when this environment has one configured (never faked).
  if (whatsAppConfig().platform) {
    await run('messaging.channel.use_platform', {}, centro, actors.owner);
    for (const [key, name, category, bodyText] of [
      [
        'care_checkin',
        'acompanhamento_pos_procedimento',
        'utility',
        'Olá, {{1}}! Aqui é a equipe da {{2}}. Como você está hoje após o procedimento? Responda esta mensagem para falar com a gente.',
      ],
      [
        'care_instructions',
        'orientacoes_pos_procedimento',
        'utility',
        'Olá, {{1}}! A {{2}} enviou as orientações de cuidados do seu procedimento. Responda esta mensagem para recebê-las.',
      ],
      [
        'media_shared',
        'midia_compartilhada',
        'utility',
        'Olá, {{1}}! A {{2}} compartilhou um arquivo com você. Responda esta mensagem para recebê-lo.',
      ],
    ] as const) {
      await run(
        'messaging.templates.create',
        { key, name, language: 'pt_BR', category, bodyText },
        { orgId: null, clinicId: null },
      );
    }
  }
  // A patient who wrote to the clinic (as a reply would arrive): unassigned, waiting for a person.
  const patients = ctx.data.patients as Record<string, string>;
  await runSystem(ctx.services, async (c) => {
    const contact = await contactForPatient(c, orgId, clinics.centro, patients['Helena Duarte']!);
    const { conversation } = await conversationFor(c, {
      orgId,
      clinicId: clinics.centro,
      contact,
      channel: 'portal',
    });
    const m = await appendMessage(c, conversation, {
      direction: 'inbound',
      kind: 'text',
      authorType: 'contact',
      channel: 'portal',
      body: 'Oi, bom dia! Minha consulta é hoje às 9h, mas surgiu um imprevisto. Posso remarcar para sexta?',
      status: 'received',
    });
    if (m) await afterInbound(c, conversation, m, contact, null);
  });
}
