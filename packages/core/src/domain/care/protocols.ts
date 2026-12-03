import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { careProtocols, newId, type CareStep, type RedFlagRule } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import type { ScopeTarget } from '../../permissions/scope';
import { orgOf } from '../clinical/shared';
import { S, iso, zId, zIso } from '../shared';

/**
 * Care protocols: what the clinic decided to send after each kind of procedure (day 0
 * instructions, check-ins on days 1, 2, 3 and 5), the words that always escalate, and the
 * pre-approved answers the patient receives. A person configures them; plans copy the protocol
 * when they start, so editing a protocol never changes a running follow-up.
 */
const TAGS = ['care'];
export const RED_FLAG_CATEGORIES = [
  'vascular_occlusion',
  'infection',
  'allergic_reaction',
  'severe_pain',
  'neurological',
  'other',
] as const;

export const zStep = z.object({
  id: z.string().regex(/^[a-z0-9_]{1,40}$/),
  day: z.number().int().min(0).max(60),
  time: z.union([z.literal('start'), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)]),
  kind: z.enum(['instructions', 'checkin']),
  text: z.string().trim().min(3).max(1000),
  quickReplies: z.array(z.string().trim().min(1).max(40)).max(3).default([]),
  askPhoto: z.boolean().default(false),
  templateKey: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .nullable()
    .default(null),
});
const zProcedureCategory = z.enum([
  'toxin',
  'filler',
  'biostimulator',
  'skin',
  'thread',
  'peel',
  'laser',
  'consultation',
  'follow_up',
  'other',
]);
const zProductKind = z.enum([
  'toxin',
  'filler',
  'biostimulator',
  'hyaluronidase',
  'skinbooster',
  'anesthetic',
  'other',
]);
const zRule = z.object({
  category: z.enum(RED_FLAG_CATEGORIES),
  keywords: z.array(z.string().trim().min(2).max(60)).min(1).max(60),
});

const zProtocolIn = {
  key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullish(),
  procedureCategories: z.array(zProcedureCategory).max(10).default([]),
  productKinds: z.array(zProductKind).max(7).default([]),
  active: z.boolean().default(true),
  steps: z.array(zStep).min(1).max(20),
  redFlagRules: z.array(zRule).max(10).default([]),
  holdingMessage: z.string().trim().min(10).max(1000),
  okReply: z.string().trim().min(3).max(1000),
  attentionReply: z.string().trim().min(3).max(1000),
  photoReply: z.string().trim().min(3).max(1000),
  ackMinutes: z.number().int().min(1).max(240).default(10),
  aiTriage: z.boolean().default(true),
};
export const zProtocolInput = z.object(zProtocolIn);
export type ProtocolInput = z.input<typeof zProtocolInput>;

export const zProtocol = z.object({
  id: zId(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  procedureCategories: z.array(z.string()),
  productKinds: z.array(z.string()),
  active: z.boolean(),
  steps: z.array(zStep),
  redFlagRules: z.array(zRule),
  holdingMessage: z.string(),
  okReply: z.string(),
  attentionReply: z.string(),
  photoReply: z.string(),
  ackMinutes: z.number().int(),
  aiTriage: z.boolean(),
  version: z.number().int(),
  archived: z.boolean(),
  updatedAt: zIso(),
});

export const protocolOut = (p: typeof careProtocols.$inferSelect) => ({
  id: p.id,
  key: p.key,
  name: p.name,
  description: p.description,
  procedureCategories: p.procedureCategories,
  productKinds: p.productKinds,
  active: p.active,
  steps: p.steps,
  redFlagRules: p.redFlagRules as z.infer<typeof zRule>[],
  holdingMessage: p.holdingMessage,
  okReply: p.okReply,
  attentionReply: p.attentionReply,
  photoReply: p.photoReply,
  ackMinutes: p.ackMinutes,
  aiTriage: p.aiTriage,
  version: p.version,
  archived: !!p.deletedAt,
  updatedAt: iso(p.updatedAt),
});

function validateSteps(steps: z.infer<typeof zStep>[]) {
  if (new Set(steps.map((s) => s.id)).size !== steps.length)
    throw new AppError('validation_failed', { details: { fields: { steps: 'duplicate_id' } } });
  if (steps.some((s) => s.time === 'start' && s.day !== 0))
    throw new AppError('validation_failed', { details: { fields: { steps: 'start_only_day_0' } } });
}

const orgScope = (_i: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget => ({
  kind: 'organization',
  orgId: ctx.tenant.orgId as string,
});
const readScope = (_i: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget =>
  ctx.tenant.clinicId
    ? { kind: 'clinic', orgId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId }
    : { kind: 'organization', orgId: ctx.tenant.orgId as string };

export const listProtocols = defineAction({
  id: 'care.protocols.list',
  method: 'GET',
  path: '/care/protocols',
  summary: S('Protocolos de cuidados', 'Care protocols', 'Protocolos de cuidados'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.protocol.read',
  scope: readScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ includeArchived: z.coerce.boolean().default(false) }),
  output: z.object({ items: z.array(zProtocol) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(careProtocols)
      .where(
        and(
          eq(careProtocols.organizationId, orgOf(ctx)),
          input.includeArchived ? undefined : isNull(careProtocols.deletedAt),
        ),
      )
      .orderBy(careProtocols.name);
    return { items: rows.map(protocolOut) };
  },
});

export async function insertProtocol(
  ctx: Pick<ActionContext, 'tx'>,
  orgId: string,
  input: z.output<typeof zProtocolInput>,
) {
  validateSteps(input.steps);
  const [row] = await ctx.tx
    .insert(careProtocols)
    .values({
      id: newId(),
      organizationId: orgId,
      key: input.key,
      name: input.name,
      description: input.description ?? null,
      procedureCategories: input.procedureCategories,
      productKinds: input.productKinds,
      active: input.active,
      steps: input.steps as CareStep[],
      redFlagRules: input.redFlagRules as RedFlagRule[],
      holdingMessage: input.holdingMessage,
      okReply: input.okReply,
      attentionReply: input.attentionReply,
      photoReply: input.photoReply,
      ackMinutes: input.ackMinutes,
      aiTriage: input.aiTriage,
    })
    .returning();
  return row!;
}

export const createProtocol = defineAction({
  id: 'care.protocols.create',
  method: 'POST',
  path: '/care/protocols',
  summary: S('Criar protocolo de cuidados', 'Create a care protocol', 'Crear protocolo de cuidados'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.protocol.manage',
  scope: orgScope,
  audit: 'mutation',
  ai: 'propose',
  input: zProtocolInput,
  output: zProtocol,
  handler: async (ctx, input) => protocolOut(await insertProtocol(ctx, orgOf(ctx), input)),
});

export const updateProtocol = defineAction({
  id: 'care.protocols.update',
  method: 'PATCH',
  path: '/care/protocols/{protocolId}',
  summary: S('Editar protocolo de cuidados', 'Edit a care protocol', 'Editar protocolo de cuidados'),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.protocol.manage',
  scope: orgScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    protocolId: zId(),
    name: zProtocolIn.name.optional(),
    description: zProtocolIn.description,
    procedureCategories: z.array(zProcedureCategory).max(10).optional(),
    productKinds: z.array(zProductKind).max(7).optional(),
    active: z.boolean().optional(),
    steps: z.array(zStep).min(1).max(20).optional(),
    redFlagRules: z.array(zRule).max(10).optional(),
    holdingMessage: zProtocolIn.holdingMessage.optional(),
    okReply: zProtocolIn.okReply.optional(),
    attentionReply: zProtocolIn.attentionReply.optional(),
    photoReply: zProtocolIn.photoReply.optional(),
    ackMinutes: z.number().int().min(1).max(240).optional(),
    aiTriage: z.boolean().optional(),
  }),
  output: zProtocol,
  handler: async (ctx, input) => {
    const [p] = await ctx.tx
      .select()
      .from(careProtocols)
      .where(
        and(
          eq(careProtocols.id, input.protocolId),
          eq(careProtocols.organizationId, orgOf(ctx)),
          isNull(careProtocols.deletedAt),
        ),
      )
      .for('update');
    if (!p) throw new AppError('not_found', { details: { resource: 'care_protocol' } });
    const { protocolId: _id, ...patch } = input;
    if (patch.steps) validateSteps(patch.steps);
    const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const [row] = await ctx.tx
      .update(careProtocols)
      .set({ ...set, version: p.version + 1 })
      .where(eq(careProtocols.id, p.id))
      .returning();
    await ctx.audit({
      action: 'care.protocols.update',
      targetType: 'care_protocol',
      targetId: p.id,
      before: protocolOut(p),
      after: protocolOut(row!),
    });
    return protocolOut(row!);
  },
});

export const archiveProtocol = defineAction({
  id: 'care.protocols.archive',
  method: 'POST',
  path: '/care/protocols/{protocolId}/archive',
  summary: S(
    'Arquivar ou restaurar protocolo de cuidados',
    'Archive or restore a care protocol',
    'Archivar o restaurar protocolo de cuidados',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.protocol.manage',
  scope: orgScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({
    protocolId: zId(),
    archived: z.boolean(),
    reason: z.string().trim().min(3).max(300).optional(),
  }),
  output: zProtocol,
  handler: async (ctx, input) => {
    const [p] = await ctx.tx
      .select()
      .from(careProtocols)
      .where(and(eq(careProtocols.id, input.protocolId), eq(careProtocols.organizationId, orgOf(ctx))));
    if (!p) throw new AppError('not_found', { details: { resource: 'care_protocol' } });
    if (input.archived && !input.reason)
      throw new AppError('validation_failed', { details: { fields: { reason: 'required' } } });
    const [row] = await ctx.tx
      .update(careProtocols)
      .set(
        input.archived
          ? { deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason ?? null }
          : { deletedAt: null },
      )
      .where(eq(careProtocols.id, p.id))
      .returning();
    return protocolOut(row!);
  },
});

export const installDefaults = defineAction({
  id: 'care.protocols.install_defaults',
  method: 'POST',
  path: '/care/protocols/defaults',
  summary: S(
    'Instalar os protocolos de cuidados sugeridos',
    'Install the suggested care protocols',
    'Instalar los protocolos de cuidados sugeridos',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: 'care.protocol.manage',
  scope: orgScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ items: z.array(zProtocol), installed: z.number().int() }),
  handler: async (ctx) => {
    const existing = await ctx.tx
      .select({ key: careProtocols.key })
      .from(careProtocols)
      .where(and(eq(careProtocols.organizationId, orgOf(ctx)), isNull(careProtocols.deletedAt)));
    let installed = 0;
    for (const d of DEFAULT_PROTOCOLS) {
      if (existing.some((e) => e.key === d.key)) continue;
      await insertProtocol(ctx, orgOf(ctx), zProtocolInput.parse(d));
      installed++;
    }
    const rows = await ctx.tx
      .select()
      .from(careProtocols)
      .where(and(eq(careProtocols.organizationId, orgOf(ctx)), isNull(careProtocols.deletedAt)))
      .orderBy(careProtocols.name);
    return { items: rows.map(protocolOut), installed };
  },
});

// ── Suggested protocols (the clinic reviews and adapts them; nothing runs until a record is signed) ──
const HOLDING =
  'Recebemos sua mensagem e {professional} já foi avisada agora. Se notar palidez, manchas arroxeadas, dor forte, febre ou falta de ar, ligue já para a clínica: {emergencyPhone}. Em caso de falta de ar ou piora rápida, procure um pronto-socorro.';
const OK_REPLY = 'Obrigada pela resposta, {name}! Seguimos acompanhando. Se algo mudar, é só escrever aqui.';
const ATTENTION =
  'Obrigada, {name}. {professional} vai ver sua mensagem ainda hoje. Se notar palidez, manchas arroxeadas ou dor forte, fale agora com a clínica: {emergencyPhone}.';
const PHOTO =
  'Recebido! {professional} vai ver sua foto ainda hoje. Se notar palidez, manchas arroxeadas ou dor forte, fale agora com a clínica: {emergencyPhone}.';
const CHECK = ['Tudo bem', 'Inchaço leve', 'Dor ou mudança de cor'];
type Rule = { category: (typeof RED_FLAG_CATEGORIES)[number]; keywords: string[] };
const ALLERGY: Rule = {
  category: 'allergic_reaction',
  keywords: [
    'falta de ar',
    'dificuldade para respirar',
    'garganta fechando',
    'língua inchada',
    'inchaço na língua',
    'urticária',
    'placas vermelhas pelo corpo',
  ],
};
const PAIN: Rule = {
  category: 'severe_pain',
  keywords: ['dor forte', 'dor intensa', 'muita dor', 'dor insuportável', 'dor que piora'],
};
const INFECTION: Rule = {
  category: 'infection',
  keywords: ['pus', 'febre', 'secreção', 'vermelhidão aumentando', 'muito quente', 'calafrio'],
};

export const DEFAULT_PROTOCOLS: ProtocolInput[] = [
  {
    key: 'toxina',
    name: 'Toxina botulínica',
    description: 'Orientações do dia e acompanhamento nos dias 1, 2, 3 e 5.',
    procedureCategories: ['toxin'],
    productKinds: ['toxin'],
    steps: [
      {
        id: 'd0',
        day: 0,
        time: 'start',
        kind: 'instructions',
        text: 'Olá, {name}! Cuidados de hoje: fique sem deitar por 4 horas, não massageie a região e evite exercícios, sauna e calor intenso até amanhã. Qualquer dúvida, responda esta mensagem.',
        quickReplies: [],
        askPhoto: false,
        templateKey: 'care_instructions',
      },
      {
        id: 'd1',
        day: 1,
        time: '10:00',
        kind: 'checkin',
        text: 'Bom dia, {name}! Como está a região tratada hoje?',
        quickReplies: CHECK,
        askPhoto: false,
        templateKey: 'care_checkin',
      },
      {
        id: 'd2',
        day: 2,
        time: '10:00',
        kind: 'checkin',
        text: 'Bom dia, {name}! Como você está se sentindo hoje? Alguma dor, inchaço ou alteração?',
        quickReplies: CHECK,
        askPhoto: false,
        templateKey: 'care_checkin',
      },
      {
        id: 'd3',
        day: 3,
        time: '10:00',
        kind: 'checkin',
        text: '{name}, passando para saber como está. Alguma pálpebra mais pesada, visão dupla ou algo diferente?',
        quickReplies: CHECK,
        askPhoto: false,
        templateKey: 'care_checkin',
      },
      {
        id: 'd5',
        day: 5,
        time: '10:00',
        kind: 'checkin',
        text: '{name}, já começou a notar o efeito? Conte para nós como está.',
        quickReplies: ['Tudo bem', 'Ainda não notei', 'Algo me preocupa'],
        askPhoto: false,
        templateKey: 'care_checkin',
      },
    ],
    redFlagRules: [
      ALLERGY,
      PAIN,
      {
        category: 'neurological',
        keywords: [
          'visão dupla',
          'pálpebra caída',
          'dificuldade para engolir',
          'dificuldade para falar',
          'fraqueza no rosto',
        ],
      },
    ],
    holdingMessage: HOLDING,
    okReply: OK_REPLY,
    attentionReply: ATTENTION,
    photoReply: PHOTO,
    ackMinutes: 15,
  },
  {
    key: 'preenchedor',
    name: 'Preenchimento com ácido hialurônico',
    description: 'Atenção a sinais de oclusão vascular, infecção e reação alérgica.',
    procedureCategories: ['filler'],
    productKinds: ['filler', 'skinbooster'],
    steps: [
      {
        id: 'd0',
        day: 0,
        time: 'start',
        kind: 'instructions',
        text: 'Olá, {name}! Cuidados de hoje: compressa fria nos primeiros dias se houver inchaço, não massageie e evite maquiagem, exercícios e calor intenso por 24 horas. Se notar palidez, manchas arroxeadas ou dor forte, fale agora com a clínica.',
        quickReplies: [],
        askPhoto: false,
        templateKey: 'care_instructions',
      },
      {
        id: 'd1',
        day: 1,
        time: '09:00',
        kind: 'checkin',
        text: 'Bom dia, {name}! Como está a região tratada hoje?',
        quickReplies: CHECK,
        askPhoto: false,
        templateKey: 'care_checkin',
      },
      {
        id: 'd2',
        day: 2,
        time: '09:00',
        kind: 'checkin',
        text: 'Bom dia, {name}! Como está a região dos lábios hoje? Se puder, envie uma foto de frente, com boa luz.',
        quickReplies: CHECK,
        askPhoto: true,
        templateKey: 'care_checkin',
      },
      {
        id: 'd3',
        day: 3,
        time: '09:00',
        kind: 'checkin',
        text: '{name}, como você está? O inchaço está diminuindo?',
        quickReplies: CHECK,
        askPhoto: false,
        templateKey: 'care_checkin',
      },
      {
        id: 'd5',
        day: 5,
        time: '09:00',
        kind: 'checkin',
        text: '{name}, como ficou o resultado? Se quiser, envie uma foto para a sua profissional.',
        quickReplies: ['Tudo bem', 'Ficou irregular', 'Algo me preocupa'],
        askPhoto: true,
        templateKey: 'care_checkin',
      },
    ],
    redFlagRules: [
      {
        category: 'vascular_occlusion',
        keywords: [
          'palidez',
          'pálido',
          'pálida',
          'esbranquiçado',
          'arroxeado',
          'arroxeada',
          'mancha roxa',
          'manchas roxas',
          'rendilhado',
          'pele fria',
          'bolhas',
          'enxergar',
          'visão embaçada',
          'perdi a visão',
        ],
      },
      INFECTION,
      ALLERGY,
      PAIN,
    ],
    holdingMessage: HOLDING,
    okReply: OK_REPLY,
    attentionReply: ATTENTION,
    photoReply: PHOTO,
    ackMinutes: 10,
  },
  {
    key: 'bioestimulador',
    name: 'Bioestimulador de colágeno',
    description: 'Orientações de massagem e acompanhamento de nódulos, infecção e dor.',
    procedureCategories: ['biostimulator'],
    productKinds: ['biostimulator'],
    steps: [
      {
        id: 'd0',
        day: 0,
        time: 'start',
        kind: 'instructions',
        text: 'Olá, {name}! Siga a massagem orientada pela sua profissional e evite calor intenso e exercícios por 24 horas. Qualquer dúvida, responda esta mensagem.',
        quickReplies: [],
        askPhoto: false,
        templateKey: 'care_instructions',
      },
      {
        id: 'd1',
        day: 1,
        time: '10:00',
        kind: 'checkin',
        text: 'Bom dia, {name}! Como está a região tratada hoje?',
        quickReplies: CHECK,
        askPhoto: false,
        templateKey: 'care_checkin',
      },
      {
        id: 'd2',
        day: 2,
        time: '10:00',
        kind: 'checkin',
        text: '{name}, está conseguindo fazer a massagem? Notou algum caroço ou dor?',
        quickReplies: CHECK,
        askPhoto: false,
        templateKey: 'care_checkin',
      },
      {
        id: 'd3',
        day: 3,
        time: '10:00',
        kind: 'checkin',
        text: '{name}, como você está hoje?',
        quickReplies: CHECK,
        askPhoto: false,
        templateKey: 'care_checkin',
      },
      {
        id: 'd5',
        day: 5,
        time: '10:00',
        kind: 'checkin',
        text: '{name}, como está a região? Se quiser, envie uma foto para a sua profissional.',
        quickReplies: CHECK,
        askPhoto: true,
        templateKey: 'care_checkin',
      },
    ],
    redFlagRules: [INFECTION, ALLERGY, PAIN],
    holdingMessage: HOLDING,
    okReply: OK_REPLY,
    attentionReply: ATTENTION,
    photoReply: PHOTO,
    ackMinutes: 15,
  },
];
