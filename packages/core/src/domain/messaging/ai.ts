import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  conversations,
  messages,
  messagingContacts,
  messagingSuggestions,
  newId,
  patients,
  withContext,
  type FaqEntry,
} from '@af/db';
import { auditDetached } from '../../actions/executor';
import type { AnyAction, Services } from '../../actions/types';
import { maskText } from '../../ai/minimise';
import { buildAiTools } from '../../actions/openapi';
import { AppError, isAppError } from '../../errors';
import { fold } from '../clinical/crypto';
import { callStructured } from './ai-call';
import { queueOutbound } from './send';
import {
  clinicInfo,
  isOpen,
  loadSettings,
  messageBody,
  open,
  publishConversation,
  runSystem,
  seal,
  type ConversationRow,
  type DbCtx,
  type SettingsRow,
} from './store';

/**
 * Secretary AI (law 8: it reads, explains and proposes; people decide). For an inbound message
 * it drafts a reply and proposes actions (book, send the price list, the consent link…) that a
 * permitted person confirms. It may answer by itself only inside rules a human configured for
 * the clinic: a FAQ answer written by a person (opening hours, address…) or the outside-hours
 * acknowledgement — never the first contact from a new number, every one audited and labelled.
 */
export interface StoredProposal {
  id: string;
  actionId: string;
  input: Record<string, unknown>;
  rationale: string;
  status: 'pending' | 'executed' | 'rejected' | 'failed';
  decidedBy: string | null;
  decidedAt: string | null;
  errorCode: string | null;
}

/** Tags of the actions the Secretary AI may propose (the person still needs the action's permission). */
const PROPOSABLE_TAGS = new Set([
  'agenda',
  'appointments',
  'messaging',
  'beautyplan',
  'plans',
  'documents',
  'consents',
  'payments',
  'patients',
  'care',
]);

async function registryRef() {
  return (await import('../../registry')).registry;
}

export async function proposableActions(): Promise<AnyAction[]> {
  const r = await registryRef();
  return r
    .all()
    .filter((a) => a.ai === 'propose' && a.auth === 'session' && a.tags.some((t) => PROPOSABLE_TAGS.has(t)))
    .slice(0, 40);
}

const zSuggest = z.object({
  reply: z.string().trim().min(1).max(1500),
  intent: z.string().max(80).nullish(),
  confidence: z.number().min(0).max(1).default(0),
  actions: z.array(z.unknown()).max(8).default([]),
});
const zProposed = z.object({
  actionId: z.string().max(120),
  input: z.record(z.string(), z.unknown()),
  rationale: z.string().trim().min(3).max(1000),
});

const SYSTEM = [
  'You are the Secretary AI of a facial-aesthetics clinic. You draft WhatsApp replies for a person at the clinic to review; you never send anything and never decide.',
  'Write in the patient’s language (default Brazilian Portuguese), warm, brief and precise, as the clinic (first person plural). Never invent prices, availability, dates or medical facts: only use what the context gives; otherwise say the team will confirm.',
  'Never diagnose or give clinical advice. If the message suggests a complication (pain, colour change, swelling getting worse, fever, difficulty breathing), the reply asks the patient to call the clinic now and the intent is "clinical_concern".',
  'When the message is exactly one of the clinic’s FAQ topics, set intent to that FAQ id and confidence to how sure you are (0–1); otherwise intent is null.',
  'You may propose up to 4 actions from the list (id and JSON input exactly as its schema), each with a short rationale; a person confirms them. Patient names appear as "Paciente"; use the ids given.',
  'Always answer by calling suggest_reply.',
].join('\n');

const TOOL = {
  name: 'suggest_reply',
  description: 'The suggested reply, its FAQ intent and proposed actions for the clinic person to review.',
  input_schema: z.toJSONSchema(zSuggest, { io: 'input' }) as { type: 'object'; [k: string]: unknown },
};

function hoursText(s: SettingsRow): string {
  const entries = Object.entries(s.openingHours).filter(([, r]) => (r?.length ?? 0) > 0);
  return entries.length
    ? entries.map(([d, r]) => `${d}: ${r.map(([a, b]) => `${a}-${b}`).join(', ')}`).join('; ')
    : 'not configured';
}

/** Drafts a suggestion for the conversation's latest inbound message (metered). */
export async function draftSuggestion(
  services: Services,
  conversationId: string,
  opts: { requestedBy: string | null },
) {
  const ctx = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [conv] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
    if (!conv || conv.deletedAt) throw new AppError('not_found', { details: { resource: 'conversation' } });
    const recent = await tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conv.id),
          isNull(messages.deletedAt),
          sql`${messages.kind} <> 'system'`,
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(20);
    const settings = await loadSettings(tx, conv.organizationId, conv.clinicId);
    const clinic = await clinicInfo({ tx, services }, conv.clinicId);
    const [contact] = await tx
      .select()
      .from(messagingContacts)
      .where(eq(messagingContacts.id, conv.contactId));
    const [patient] = conv.patientId
      ? await tx.select({ id: patients.id }).from(patients).where(eq(patients.id, conv.patientId))
      : [];
    return {
      conv,
      recent: recent.reverse(),
      settings,
      clinic,
      contact: contact!,
      patientId: patient?.id ?? null,
    };
  });
  const { conv, recent, settings, clinic } = ctx;
  const lastInbound = [...recent].reverse().find((m) => m.direction === 'inbound') ?? null;
  const profile = await open(
    services,
    'messaging_contacts',
    'profile_name',
    ctx.contact.id,
    ctx.contact.profileNameCiphertext,
  ).catch(() => null);
  const pseudonymise = (t: string) => {
    let out = maskText(t);
    for (const n of [profile, ...(profile?.split(' ') ?? [])].filter((x): x is string => !!x && x.length > 2))
      out = out.split(n).join('Paciente');
    return out;
  };
  const transcript: string[] = [];
  for (const m of recent) {
    if (m.direction === 'internal') continue;
    const body = await messageBody(services, m);
    const who =
      m.direction === 'inbound' ? 'PATIENT' : m.authorType === 'user' ? 'CLINIC' : 'CLINIC (automatic)';
    transcript.push(
      `${who} [${m.createdAt.toISOString()}]: ${m.kind === 'media' ? `[${m.mediaKind}] ` : ''}${body ? pseudonymise(body) : ''}`,
    );
  }
  const actions = await proposableActions();
  const schemas = new Map(
    buildAiTools(await registryRef(), (a) => actions.includes(a)).map((t) => [t.actionId, t.input_schema]),
  );
  const tz = clinic?.timeZone ?? 'America/Sao_Paulo';
  const now = services.now();
  const context = [
    `<clinic>name: ${clinic?.name ?? ''}\naddress: ${settings.addressText ?? 'not configured'}\nopening hours (${tz}): ${hoursText(settings)}\nopen now: ${isOpen(settings.openingHours, tz, now) ? 'yes' : 'no'}\nnow: ${now.toISOString()}</clinic>`,
    `<faqs>\n${settings.faqs.map((f) => `- id: ${f.id} · question: ${f.question} · answer: ${f.answer}`).join('\n') || 'none'}\n</faqs>`,
    `<conversation conversationId="${conv.id}"${ctx.patientId ? ` patientId="${ctx.patientId}"` : ' patient="not registered yet"'} clinicId="${conv.clinicId}" firstContact="${conv.firstContact}">\n${transcript.join('\n')}\n</conversation>`,
    `<actions>\n${actions.map((a) => `- ${a.id}: ${a.summary.en}. input schema: ${JSON.stringify(schemas.get(a.id) ?? {})}`).join('\n')}\n</actions>`,
  ].join('\n\n');
  const key = randomUUID();
  const out = await callStructured(services, {
    orgId: conv.organizationId,
    clinicId: conv.clinicId,
    actorUserId: opts.requestedBy,
    key: `secretary:${conv.id}:${key}`,
    system: SYSTEM,
    user: context,
    tool: TOOL,
  });
  const parsed = zSuggest.safeParse(out.input);
  if (!parsed.success) throw new AppError('ai_unavailable', { details: { reason: 'invalid_answer' } });
  const valid: StoredProposal[] = [];
  for (const raw of parsed.data.actions.slice(0, 4)) {
    // Each proposal is checked on its own: an invalid one is dropped, never shown to a person.
    const p = zProposed.safeParse(raw);
    if (!p.success) continue;
    const a = p.data;
    const action = actions.find((x) => x.id === a.actionId);
    if (!action || !action.input.safeParse(a.input).success) continue;
    valid.push({
      id: randomUUID(),
      actionId: a.actionId,
      input: a.input,
      rationale: a.rationale,
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      errorCode: null,
    });
  }
  const suggestion = await runSystem(services, async (c) => {
    await c.tx
      .update(messagingSuggestions)
      .set({ status: 'superseded' })
      .where(and(eq(messagingSuggestions.conversationId, conv.id), eq(messagingSuggestions.status, 'ready')));
    const id = newId();
    const [row] = await c.tx
      .insert(messagingSuggestions)
      .values({
        id,
        organizationId: conv.organizationId,
        clinicId: conv.clinicId,
        conversationId: conv.id,
        forMessageId: lastInbound?.id ?? null,
        draftCiphertext: seal(services, 'messaging_suggestions', 'draft', id, parsed.data.reply),
        proposalsCiphertext: seal(services, 'messaging_suggestions', 'proposals', id, JSON.stringify(valid)),
        intent: parsed.data.intent ?? null,
        requestedBy: opts.requestedBy,
        model: out.model,
        inputTokens: out.inputTokens,
        outputTokens: out.outputTokens,
        costCents: out.costCents,
      })
      .returning();
    await c.tx.update(conversations).set({ suggestionReady: true }).where(eq(conversations.id, conv.id));
    publishConversation(c, conv, 'suggestion.ready', { suggestionId: id });
    return row!;
  });
  await auditDetached(services, {
    action: 'messaging.suggestion.drafted',
    outcome: 'success',
    actorType: opts.requestedBy ? 'user' : 'ai',
    actorUserId: opts.requestedBy,
    organizationId: conv.organizationId,
    clinicId: conv.clinicId,
    targetType: 'messaging_suggestion',
    targetId: suggestion.id,
    metadata: {
      conversationId: conv.id,
      model: out.model,
      costCents: out.costCents,
      proposals: valid.map((p) => p.actionId),
      intent: parsed.data.intent ?? null,
    },
  });
  return { suggestion, intent: parsed.data.intent ?? null, confidence: parsed.data.confidence };
}

export async function openProposals(
  services: Services,
  s: { id: string; proposalsCiphertext: string | null },
): Promise<StoredProposal[]> {
  const raw = await open(services, 'messaging_suggestions', 'proposals', s.id, s.proposalsCiphertext);
  return raw ? (JSON.parse(raw) as StoredProposal[]) : [];
}

/** A FAQ whose keywords (written by a person) all-but-certainly match a short message. */
export function faqByKeywords(faqs: readonly FaqEntry[], text: string): FaqEntry | null {
  const t = ` ${fold(text)} `;
  if (t.length > 220) return null;
  return (
    faqs.find(
      (f) => f.autoAnswer && f.keywords.some((k) => fold(k).length >= 3 && t.includes(` ${fold(k)} `)),
    ) ?? null
  );
}

const AUTO_CONFIDENCE = 0.85;

/**
 * The automations a human configured, run by the worker for one inbound message (job
 * `messaging.automation`): FAQ answers, the outside-hours acknowledgement and AI drafts.
 */
export async function runAutomation(
  services: Services,
  messageId: string,
): Promise<{ answered: string | null; acknowledged: boolean; drafted: boolean }> {
  const loaded = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [m] = await tx.select().from(messages).where(eq(messages.id, messageId));
    if (!m || m.direction !== 'inbound') return null;
    const [conv] = await tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
    const settings = await loadSettings(tx, conv!.organizationId, conv!.clinicId);
    const clinic = await clinicInfo({ tx, services }, conv!.clinicId);
    // Only the latest inbound gets automations (a burst of messages is answered once).
    const [newer] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, m.conversationId),
          eq(messages.direction, 'inbound'),
          gt(messages.createdAt, m.createdAt),
        ),
      )
      .limit(1);
    return { m, conv: conv!, settings, tz: clinic?.timeZone ?? 'America/Sao_Paulo', superseded: !!newer };
  });
  const result = { answered: null as string | null, acknowledged: false, drafted: false };
  if (!loaded || loaded.superseded) return result;
  const { m, conv, settings, tz } = loaded;
  const text = (await messageBody(services, m)) ?? '';
  const auto = !conv.firstContact && !conv.carePlanId && !conv.alert;
  // 1. A FAQ answer written by a person, matched by its keywords.
  const byKeyword = auto && text ? faqByKeywords(settings.faqs, text) : null;
  if (byKeyword) {
    result.answered = await autoAnswer(services, conv, byKeyword.answer, `faq:${byKeyword.id}`, m.id);
    if (result.answered) return result;
  }
  // 2. AI draft (the clinic turned it on); its FAQ intent may answer within the same rules.
  if (settings.autoDraft) {
    try {
      const d = await draftSuggestion(services, conv.id, { requestedBy: null });
      result.drafted = true;
      const faq = settings.faqs.find((f) => f.id === d.intent && f.autoAnswer);
      if (auto && faq && d.confidence >= AUTO_CONFIDENCE) {
        result.answered = await autoAnswer(services, conv, faq.answer, `faq:${faq.id}`, m.id);
        if (result.answered) return result;
      }
    } catch (error) {
      // Paused spend, AI unavailable: the message stays with the people (nobody is left unanswered).
      if (!isAppError(error)) throw error;
    }
  }
  // 3. Outside opening hours: the acknowledgement a person wrote (once per 12 h).
  if (
    auto &&
    settings.outsideHoursAckEnabled &&
    settings.outsideHoursAckText &&
    !isOpen(settings.openingHours, tz, m.createdAt)
  ) {
    const [recentAck] = await withContext(services.db, { scope: 'system' }, (tx) =>
      tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conv.id),
            eq(messages.autoRule, 'outside_hours'),
            gt(messages.createdAt, new Date(services.now().getTime() - 12 * 3_600_000)),
          ),
        )
        .limit(1),
    );
    if (!recentAck) {
      const id = await autoAnswer(services, conv, settings.outsideHoursAckText, 'outside_hours', m.id, false);
      result.acknowledged = !!id;
    }
  }
  return result;
}

async function autoAnswer(
  services: Services,
  conv: ConversationRow,
  text: string,
  rule: string,
  answering: string,
  answers = true,
): Promise<string | null> {
  try {
    const id = await runSystem(services, async (c: DbCtx) => {
      const [fresh] = await c.tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, conv.id))
        .for('update');
      // A person already answered: nothing automatic.
      if (answers && !fresh?.awaitingSince) return null;
      const [contact] = await c.tx
        .select()
        .from(messagingContacts)
        .where(eq(messagingContacts.id, conv.contactId));
      const out = await queueOutbound(c, {
        conversation: fresh!,
        contact: contact!,
        text,
        authorType: 'auto_rule',
        authorUserId: null,
        purpose: 'secretary',
        autoRule: rule,
        strict: true,
        answers,
        source: { type: 'message', id: answering },
      });
      return out.message.id;
    });
    if (id)
      await auditDetached(services, {
        action: 'messaging.auto_answer',
        outcome: 'success',
        actorType: 'system',
        organizationId: conv.organizationId,
        clinicId: conv.clinicId,
        targetType: 'message',
        targetId: id,
        metadata: { rule, conversationId: conv.id, answering },
      });
    return id;
  } catch (error) {
    if (!isAppError(error)) throw error;
    await auditDetached(services, {
      action: 'messaging.auto_answer',
      outcome: 'failure',
      actorType: 'system',
      organizationId: conv.organizationId,
      clinicId: conv.clinicId,
      targetType: 'conversation',
      targetId: conv.id,
      reason: error.code,
      metadata: { rule },
    });
    return null;
  }
}
