import { and, asc, eq, isNull } from 'drizzle-orm';
import { clinics, whatsappTemplates, type Tx } from '@af/db';
import { whatsAppConfig } from '../messaging/graph';
import { clinicAccount, type AccountRow } from '../messaging/store';
import type { CampaignSender } from './estimate';

/**
 * Which channel a unit can send marketing through right now: its own WhatsApp number (the clinic
 * pays Meta), the platform's number (billed per message at the Founder's price), or none; and the
 * approved WhatsApp templates of the marketing category that sender may use outside the 24-hour
 * window (Meta's rule for business-initiated messages).
 */
export interface UnitSender {
  readonly whatsapp: Exclude<CampaignSender, 'email'>;
  readonly account: AccountRow | null;
}

export async function unitSender(tx: Tx, clinicId: string): Promise<UnitSender> {
  const account = await clinicAccount(tx, clinicId);
  if (!account || account.status !== 'connected') return { whatsapp: 'none', account };
  if (account.mode === 'own') return { whatsapp: account.phoneNumberId ? 'own' : 'none', account };
  return { whatsapp: whatsAppConfig().platform ? 'platform' : 'none', account };
}

export interface MarketingTemplate {
  readonly key: string;
  readonly name: string;
  readonly language: string;
  readonly bodyText: string;
  readonly paramCount: number;
}

export async function marketingTemplates(tx: Tx, sender: UnitSender): Promise<MarketingTemplate[]> {
  if (sender.whatsapp === 'none') return [];
  const owner = sender.whatsapp === 'own' && sender.account ? eq(whatsappTemplates.whatsappAccountId, sender.account.id) : isNull(whatsappTemplates.whatsappAccountId);
  const rows = await tx
    .select()
    .from(whatsappTemplates)
    .where(and(owner, eq(whatsappTemplates.status, 'approved'), eq(whatsappTemplates.category, 'marketing'), isNull(whatsappTemplates.deletedAt)))
    .orderBy(asc(whatsappTemplates.key), asc(whatsappTemplates.language))
    .limit(200);
  return rows.map((t) => ({ key: t.key, name: t.name, language: t.language, bodyText: t.bodyText, paramCount: t.paramCount }));
}

export async function clinicName(tx: Tx, clinicId: string): Promise<string> {
  const [c] = await tx.select({ name: clinics.name }).from(clinics).where(eq(clinics.id, clinicId));
  return c?.name ?? '';
}
