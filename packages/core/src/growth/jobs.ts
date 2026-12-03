import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { waitlistEntries, withContext } from '@af/db';
import type { Services } from '../actions/types';
import { rollupAnalytics } from './analytics';
import { loadGrowthSettings } from './content';
import { aadWaitlist, confirmationMail, opaqueToken, purgeUnconfirmed } from './waitlist';

/** Worker entry points of the growth area (scheduled jobs). */

/** Reminds pending entries to confirm, at most `maxReminders` times, after `confirmReminderHours`. */
export async function sendConfirmationReminders(services: Services, limit = 500): Promise<{ sent: number }> {
  // Mails go out after the new tokens are committed (a rolled-back link is never sent).
  const mails = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const growth = await loadGrowthSettings(tx);
    const out: ReturnType<typeof confirmationMail>[] = [];
    if (growth.maxReminders === 0) return out;
    const now = services.now();
    const cutoff = new Date(now.getTime() - growth.confirmReminderHours * 3_600_000);
    const rows = await tx
      .select()
      .from(waitlistEntries)
      .where(
        and(
          eq(waitlistEntries.status, 'pending'),
          isNull(waitlistEntries.deletedAt),
          lt(waitlistEntries.confirmationSentAt, cutoff),
          lt(waitlistEntries.remindersSent, growth.maxReminders),
          sql`${waitlistEntries.emailCiphertext} is not null`,
        ),
      )
      .limit(limit)
      .for('update', { skipLocked: true });
    for (const e of rows) {
      const email = await services.crypto.decrypt(e.emailCiphertext!, aadWaitlist('email', e.id));
      const name = e.nameCiphertext ? await services.crypto.decrypt(e.nameCiphertext, aadWaitlist('name', e.id)) : '';
      const confirm = opaqueToken();
      const unsubscribe = opaqueToken();
      await tx
        .update(waitlistEntries)
        .set({ confirmTokenHash: confirm.hash, unsubscribeTokenHash: unsubscribe.hash, confirmationSentAt: now, remindersSent: e.remindersSent + 1 })
        .where(eq(waitlistEntries.id, e.id));
      out.push(confirmationMail(services, { locale: e.locale, name, email, token: confirm.token, unsubscribeToken: unsubscribe.token, bonus: growth.referralBonusPositions, reminder: true }));
    }
    return out;
  });
  for (const m of mails) await services.mailer.send(m);
  return { sent: mails.length };
}

/** Personal data of entries never confirmed is erased after the purge window. */
export async function purgeWaitlist(services: Services): Promise<{ purged: number }> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const growth = await loadGrowthSettings(tx);
    const now = services.now();
    return { purged: await purgeUnconfirmed(tx, new Date(now.getTime() - growth.purgeUnconfirmedDays * 86_400_000), now) };
  });
}

export async function analyticsRollup(services: Services): Promise<{ rows: number; saltsDestroyed: number }> {
  return withContext(services.db, { scope: 'system' }, (tx) => rollupAnalytics(tx, services.now()));
}
