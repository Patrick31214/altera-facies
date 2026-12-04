import { eq, sql } from 'drizzle-orm';
import { marketingCampaignRecipients, marketingCampaigns, patients } from '@af/db';
import type { Services } from '../../actions/types';
import { writeAudit } from '../../audit/writer';
import { isAppError } from '../../errors';
import { L, localizedText, type Locale } from '../../i18n/index';
import { localParts, parseTime } from '../agenda/time';
import { openJson, openText } from '../clinical/crypto';
import { clinicTimeZone } from '../clinical/stock';
import { queueOutbound } from '../messaging/send';
import { appendMessage, clinicAccount, contactForPatient, conversationFor, patientEmail, runSystem, type DbCtx } from '../messaging/store';
import { CAMPAIGN_METER, EMAIL_METER, type CampaignRow } from './campaigns';
import { clinicName, marketingTemplates, unitSender } from './channel';
import { firstName, renderVariables, type Variable } from './content';
import { campaignCost, withinApproved, type UnitPrice } from './estimate';
import { exclusionSql } from './filters';
import { notifyCompleted, notifyPaused, type PauseReason } from './notify';
import { unsubscribeToken } from './preferences';
import { meterPrice } from './pricing';
import { loadMarketingSettings, type MarketingSettingsView } from './settings';

/**
 * Sending a confirmed campaign (worker). Every minute the tick (and, right after a confirmation,
 * a dispatch job) sends the next batch of each campaign that is due:
 *
 * - only inside the organization's send window (days and hours, in the unit's time zone);
 * - at most `ratePerMinute` messages per campaign per minute;
 * - each patient re-checked at send time: marketing consent, opt-in on the channel, no opt-out
 *   (including WhatsApp's PARAR), a contact, and no other campaign message within the frequency cap;
 * - the Founder's kill switch and limits are checked before each batch, and the amount sent never
 *   exceeds what the person approved at the current price: any of these pauses the campaign and
 *   notifies the people who can resume it (a new human confirmation);
 * - idempotent: one recipient row per patient, locked while it is sent, queued exactly once.
 *
 * WhatsApp goes through the inbox's outbound queue (approved marketing template, metered on the
 * platform number), so replies land in the unit's inbox like any conversation (law 10). E-mail is
 * sent with a one-click unsubscribe link and the portal link to answer.
 */
export interface DispatchResult {
  readonly campaignId: string;
  readonly state: 'busy' | 'not_due' | 'outside_window' | 'rate_limited' | 'sent' | 'completed' | 'paused' | 'inactive';
  readonly sent: number;
  readonly skipped: number;
  readonly failed: number;
  readonly pausedReason?: PauseReason;
}

const SKIP: Record<string, string> = { consent_required: 'consent_missing', messaging_window_closed: 'template_unavailable' };

/** Whether `now` is inside the send window (days 0–6 and HH:MM range, local to the unit). */
export function insideWindow(now: Date, timeZone: string, s: Pick<MarketingSettingsView, 'sendDays' | 'sendFrom' | 'sendUntil'>): boolean {
  const p = localParts(now, timeZone);
  return s.sendDays.includes(p.weekday) && p.minutes >= parseTime(s.sendFrom) && p.minutes < parseTime(s.sendUntil);
}

async function pause(c: DbCtx, camp: CampaignRow, reason: PauseReason): Promise<DispatchResult> {
  const now = c.services.now();
  await c.tx.update(marketingCampaigns).set({ status: 'paused', pausedAt: now, pausedReason: reason, lastDispatchAt: now }).where(eq(marketingCampaigns.id, camp.id));
  await writeAudit(c.tx, { action: 'marketing.campaigns.pause', outcome: 'success', actorType: 'system', organizationId: camp.organizationId, clinicId: camp.clinicId, targetType: 'marketing_campaign', targetId: camp.id, before: { status: camp.status }, after: { status: 'paused', reason } });
  await notifyPaused(c, camp, reason, now);
  return { campaignId: camp.id, state: 'paused', sent: 0, skipped: 0, failed: 0, pausedReason: reason };
}

async function complete(c: DbCtx, camp: CampaignRow, r: Omit<DispatchResult, 'state' | 'campaignId'>): Promise<DispatchResult> {
  const now = c.services.now();
  await c.tx.update(marketingCampaigns).set({ status: 'completed', completedAt: now, lastDispatchAt: now }).where(eq(marketingCampaigns.id, camp.id));
  await writeAudit(c.tx, { action: 'marketing.campaigns.complete', outcome: 'success', actorType: 'system', organizationId: camp.organizationId, clinicId: camp.clinicId, targetType: 'marketing_campaign', targetId: camp.id, before: { status: camp.status }, after: { status: 'completed' } });
  await notifyCompleted(c, camp);
  return { campaignId: camp.id, state: 'completed', ...r };
}

async function counts(c: DbCtx, campaignId: string, now: Date) {
  const [x] = await c.tx
    .select({
      pending: sql<number>`count(*) filter (where ${marketingCampaignRecipients.status} = 'pending')::int`,
      queued: sql<number>`count(*) filter (where ${marketingCampaignRecipients.status} = 'queued')::int`,
      lastMinute: sql<number>`count(*) filter (where ${marketingCampaignRecipients.queuedAt} > ${new Date(now.getTime() - 60_000).toISOString()}::timestamptz)::int`,
    })
    .from(marketingCampaignRecipients)
    .where(eq(marketingCampaignRecipients.campaignId, campaignId));
  return { pending: x?.pending ?? 0, queued: x?.queued ?? 0, lastMinute: x?.lastMinute ?? 0 };
}

type Due = {
  id: string;
  patient_id: string;
  reason: string | null;
  capped: boolean;
  active: boolean;
};

async function nextBatch(c: DbCtx, camp: CampaignRow, size: number, capDays: number, now: Date): Promise<Due[]> {
  const r = await c.tx.execute<Due>(sql`
    select r.id, r.patient_id, ${exclusionSql(camp.channel, now)} as reason,
      exists (
        select 1 from marketing_campaign_recipients o
        where o.patient_id = r.patient_id and o.channel = r.channel and o.status = 'queued' and o.campaign_id <> r.campaign_id
          and o.queued_at > ${now.toISOString()}::timestamptz - make_interval(days => ${capDays}::int)
      ) as capped,
      (p.deleted_at is null and p.status = 'active') as active
    from marketing_campaign_recipients r join patients p on p.id = r.patient_id
    where r.campaign_id = ${camp.id} and r.status = 'pending'
    order by r.id
    limit ${size}
    for update of r skip locked`);
  return r.rows;
}

interface Personal {
  readonly vars: Record<Variable, string>;
  readonly locale: Locale;
}

async function personalFor(c: DbCtx, patientId: string, clinic: string): Promise<Personal> {
  const [p] = await c.tx.select().from(patients).where(eq(patients.id, patientId));
  if (!p) return { vars: { primeiro_nome: '', clinica: clinic }, locale: 'pt-BR' };
  const profile = await openJson<{ socialName?: string | null }>(c.services.crypto, 'patients', 'profile', p.id, p.profileCiphertext);
  const name = profile?.socialName || (await openText(c.services.crypto, 'patients', 'full_name', p.id, p.fullNameCiphertext));
  return { vars: { primeiro_nome: firstName(name), clinica: clinic }, locale: p.preferredLocale };
}

const EMAIL_FOOTER = {
  reply: L('Para responder, use a área do paciente: {url}', 'To reply, use the patient area: {url}', 'Para responder, use el área del paciente: {url}'),
  unsubscribe: L('Para não receber mais e-mails de marketing desta clínica: {url}', 'To stop receiving marketing e-mails from this clinic: {url}', 'Para no recibir más correos de marketing de esta clínica: {url}'),
};
const fillUrl = (t: string, url: string) => t.replace('{url}', url);

type Outcome = { status: 'queued'; messageId: string; conversationId: string } | { status: 'skipped' | 'failed'; reason: string };

async function sendWhatsApp(c: DbCtx, camp: CampaignRow, due: Due, { vars }: Personal): Promise<Outcome> {
  const contact = await contactForPatient(c, camp.organizationId, camp.clinicId, due.patient_id);
  if (!contact.phoneBidx) return { status: 'skipped', reason: 'contact_missing' };
  const account = await clinicAccount(c.tx, camp.clinicId);
  const { conversation } = await conversationFor(c, { orgId: camp.organizationId, clinicId: camp.clinicId, contact, channel: account?.mode === 'own' ? 'whatsapp_own' : 'whatsapp_platform' });
  const { message, channel } = await queueOutbound(c, {
    conversation,
    contact,
    text: null,
    template: { key: camp.templateKey!, params: camp.templateParams.map((p) => renderVariables(p, vars)) },
    authorType: 'system',
    authorUserId: camp.confirmedBy,
    purpose: 'campaign',
    source: { type: 'marketing_campaign', id: due.id },
    strict: true,
    answers: false,
  });
  if (channel !== 'whatsapp') return { status: 'failed', reason: 'channel_not_connected' };
  return { status: 'queued', messageId: message.id, conversationId: conversation.id };
}

async function sendEmail(c: DbCtx, camp: CampaignRow, due: Due, { vars, locale }: Personal): Promise<Outcome> {
  const to = await patientEmail(c, due.patient_id);
  if (!to) return { status: 'skipped', reason: 'contact_missing' };
  const contact = await contactForPatient(c, camp.organizationId, camp.clinicId, due.patient_id);
  const account = contact.phoneBidx ? await clinicAccount(c.tx, camp.clinicId) : null;
  const convChannel = account?.mode === 'own' ? 'whatsapp_own' : account?.mode === 'platform' ? 'whatsapp_platform' : 'portal';
  const { conversation } = await conversationFor(c, { orgId: camp.organizationId, clinicId: camp.clinicId, contact, channel: convChannel });
  const subject = renderVariables(camp.emailSubject ?? '', vars);
  const body = renderVariables(camp.emailBody ?? '', vars);
  const cfg = c.services.config;
  const token = unsubscribeToken(cfg.secretKey, due.id);
  const unsubscribe = new URL(`/descadastro/${token}`, cfg.appUrl).toString();
  // Mail clients' "unsubscribe" button POSTs here (RFC 8058); the API is served under /v1 on the app's origin.
  const oneClick = new URL(`/v1/public/marketing/one-click/${token}`, cfg.appUrl).toString();
  const reply = new URL('/mensagens', cfg.portalUrl ?? cfg.appUrl).toString();
  const message = await appendMessage(c, conversation, {
    direction: 'outbound',
    kind: 'text',
    authorType: 'system',
    authorUserId: camp.confirmedBy,
    channel: 'email',
    body: `${subject}\n\n${body}`,
    purpose: 'campaign',
    sourceType: 'marketing_campaign',
    sourceId: due.id,
    status: 'sent',
    sentAt: c.services.now(),
  });
  if (!message) return { status: 'failed', reason: 'duplicate' };
  const footer = [fillUrl(localizedText(EMAIL_FOOTER.reply, locale), reply), fillUrl(localizedText(EMAIL_FOOTER.unsubscribe, locale), unsubscribe)].join('\n');
  c.afterCommit(async () => {
    await c.services.mailer.send({ to, subject, text: `${body}\n\n—\n${footer}`, kind: 'marketing', listUnsubscribeUrl: oneClick });
  });
  return { status: 'queued', messageId: message.id, conversationId: conversation.id };
}

/** Sends the next batch of one campaign (see the module comment). */
export async function dispatchCampaign(services: Services, campaignId: string): Promise<DispatchResult> {
  return runSystem(services, async (c) => {
    const now = services.now();
    const idle = (state: DispatchResult['state']): DispatchResult => ({ campaignId, state, sent: 0, skipped: 0, failed: 0 });
    const r = await c.tx.execute<{ id: string }>(sql`select id from marketing_campaigns where id = ${campaignId} for update skip locked`);
    if (!r.rows.length) return idle('busy');
    let [camp] = await c.tx.select().from(marketingCampaigns).where(eq(marketingCampaigns.id, campaignId));
    if (!camp || camp.deletedAt || (camp.status !== 'scheduled' && camp.status !== 'sending')) return idle('inactive');
    if (camp.status === 'scheduled') {
      if (camp.scheduledAt && camp.scheduledAt.getTime() > now.getTime()) return idle('not_due');
      [camp] = await c.tx.update(marketingCampaigns).set({ status: 'sending', startedAt: now }).where(eq(marketingCampaigns.id, camp.id)).returning();
      await writeAudit(c.tx, { action: 'marketing.campaigns.start', outcome: 'success', actorType: 'system', organizationId: camp!.organizationId, clinicId: camp!.clinicId, targetType: 'marketing_campaign', targetId: camp!.id, before: { status: 'scheduled' }, after: { status: 'sending' } });
    }
    const cur = camp!;
    const settings = await loadMarketingSettings(c.tx, cur.organizationId);
    if (!insideWindow(now, await clinicTimeZone(c.tx, cur.clinicId), settings)) return idle('outside_window');
    const n = await counts(c, cur.id, now);
    if (n.pending === 0) return complete(c, cur, { sent: 0, skipped: 0, failed: 0 });
    const room = settings.ratePerMinute - n.lastMinute;
    if (room <= 0) return idle('rate_limited');

    // The channel and what each message costs now.
    let price: UnitPrice | null = null;
    let sender: 'platform' | 'own' | 'email' = 'email';
    if (cur.channel === 'whatsapp') {
      const s = await unitSender(c.tx, cur.clinicId);
      if (s.whatsapp === 'none') return pause(c, cur, 'channel_not_connected');
      const templates = await marketingTemplates(c.tx, s);
      if (!templates.some((t) => t.key === cur.templateKey && t.paramCount === cur.templateParams.length)) return pause(c, cur, 'template_unavailable');
      sender = s.whatsapp;
      if (sender === 'platform') {
        price = await meterPrice(c.tx, CAMPAIGN_METER, cur.organizationId);
        if (!price) return pause(c, cur, 'price_changed');
      }
    }
    const batch = await nextBatch(c, cur, Math.min(room, n.pending), settings.frequencyCapDays, now);
    if (!batch.length) return idle('busy');
    if (!withinApproved(cur.approvedAmountCents ?? 0, n.queued, batch.length, price)) return pause(c, cur, 'price_changed');
    const cost = campaignCost({ sender, recipients: batch.length, price, meter: cur.channel === 'whatsapp' ? CAMPAIGN_METER : null, currency: cur.approvedCurrency ?? price?.currency ?? '' });
    try {
      await services.spend.assertAllowed({ orgId: cur.organizationId, meter: cur.channel === 'whatsapp' ? CAMPAIGN_METER : EMAIL_METER, estimatedAmountCents: cost.amountCents, estimatedCostCents: cost.costCents });
    } catch (error) {
      if (isAppError(error) && (error.code === 'spend_paused' || error.code === 'spend_limit_reached')) return pause(c, cur, error.code);
      throw error;
    }

    const clinic = await clinicName(c.tx, cur.clinicId);
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    let stop: PauseReason | null = null;
    for (const due of batch) {
      if (stop) break;
      const mark = async (o: Outcome) => {
        if (o.status === 'queued') {
          sent++;
          await c.tx.update(marketingCampaignRecipients).set({ status: 'queued', messageId: o.messageId, conversationId: o.conversationId, queuedAt: services.now(), reason: null }).where(eq(marketingCampaignRecipients.id, due.id));
        } else {
          if (o.status === 'skipped') skipped++;
          else failed++;
          await c.tx.update(marketingCampaignRecipients).set({ status: o.status, reason: o.reason }).where(eq(marketingCampaignRecipients.id, due.id));
        }
      };
      if (!due.active) {
        await mark({ status: 'skipped', reason: 'patient_inactive' });
        continue;
      }
      if (due.reason) {
        await mark({ status: 'skipped', reason: due.reason });
        continue;
      }
      if (due.capped) {
        await mark({ status: 'skipped', reason: 'frequency_cap' });
        continue;
      }
      // Each patient in its own savepoint: one failure never sends or loses another's message.
      const hooks: (() => Promise<void>)[] = [];
      try {
        const outcome = await c.tx.transaction(async (sp) => {
          const inner: DbCtx = { tx: sp, services, afterCommit: (f) => hooks.push(f) };
          const who = await personalFor(inner, due.patient_id, clinic);
          return cur.channel === 'whatsapp' ? sendWhatsApp(inner, cur, due, who) : sendEmail(inner, cur, due, who);
        });
        for (const h of hooks) c.afterCommit(h);
        await mark(outcome);
      } catch (error) {
        if (!isAppError(error)) throw error;
        if (error.code === 'spend_paused' || error.code === 'spend_limit_reached' || error.code === 'channel_not_connected') stop = error.code;
        else if (error.code === 'validation_failed') stop = 'template_unavailable';
        else if (error.code === 'rate_limited') continue; // the conversation's burst limit: next minute
        else await mark({ status: SKIP[error.code] ? 'skipped' : 'failed', reason: SKIP[error.code] ?? error.code });
      }
    }
    await c.tx.update(marketingCampaigns).set({ lastDispatchAt: now }).where(eq(marketingCampaigns.id, cur.id));
    if (stop) {
      const p = await pause(c, cur, stop);
      return { ...p, sent, skipped, failed };
    }
    const after = await counts(c, cur.id, now);
    if (after.pending === 0) return complete(c, cur, { sent, skipped, failed });
    return { campaignId: cur.id, state: 'sent', sent, skipped, failed };
  });
}

/** The minute tick: starts scheduled campaigns that are due and sends the next batch of each running one. */
export async function dispatchDueCampaigns(services: Services, limit = 200): Promise<DispatchResult[]> {
  const ids = await runSystem(services, async (c) => {
    const r = await c.tx.execute<{ id: string }>(sql`
      select id from marketing_campaigns
      where deleted_at is null
        and (status = 'sending' or (status = 'scheduled' and (scheduled_at is null or scheduled_at <= ${services.now().toISOString()}::timestamptz)))
      order by last_dispatch_at asc nulls first, id
      limit ${limit}`);
    return r.rows.map((x) => x.id);
  });
  const out: DispatchResult[] = [];
  for (const id of ids) {
    try {
      out.push(await dispatchCampaign(services, id));
    } catch (error) {
      console.error('[marketing] campaign dispatch failed', id, error);
    }
  }
  return out;
}
