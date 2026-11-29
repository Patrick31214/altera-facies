import { sql } from 'drizzle-orm';
import { founder, withContext } from '@af/db';
import type { Services } from '../actions/types';
import { writeAudit } from '../audit/writer';
import { checkPasswordPolicy } from '../crypto/passwords';
import { createUser, findUserIdByEmail } from '../auth/users';
import { normalizeEmail } from '../validators/index';
import { syncPermissionCatalog } from '../permissions/sync';
import { seedRoleTemplates } from './team';

export class FounderBootstrapError extends Error {
  constructor(readonly reason: 'already_bootstrapped' | 'invalid_email' | 'weak_password' | 'email_in_use') {
    super(reason);
    this.name = 'FounderBootstrapError';
  }
}

/**
 * Creates the Founder exactly once (`pnpm founder:bootstrap`). The Founder is not a role: it is
 * the singleton `founder` row, checked by code before any permission. 2FA setup is forced at the
 * first sign-in, like for every staff account. Running it again is refused.
 */
export async function bootstrapFounder(
  services: Pick<Services, 'db' | 'crypto' | 'permissions'>,
  input: { email: string; displayName: string; password: string; from?: string },
): Promise<{ userId: string }> {
  const email = normalizeEmail(input.email);
  if (!email) throw new FounderBootstrapError('invalid_email');
  if (!checkPasswordPolicy(input.password, { email, name: input.displayName })) throw new FounderBootstrapError('weak_password');
  await syncPermissionCatalog(services.db);
  const userId = await withContext(services.db, { scope: 'system' }, async (tx) => {
    // Serialise concurrent bootstraps.
    await tx.execute(sql`select pg_advisory_xact_lock(774211906)`);
    const existing = await tx.execute(sql`select 1 from founder where singleton`);
    if (existing.rows.length) throw new FounderBootstrapError('already_bootstrapped');
    if (await findUserIdByEmail(tx, services.crypto, email)) throw new FounderBootstrapError('email_in_use');
    const id = await createUser(tx, services.crypto, { email, displayName: input.displayName, password: input.password });
    await tx.insert(founder).values({ userId: id, bootstrappedFrom: input.from ?? null });
    await seedRoleTemplates(tx, null);
    await writeAudit(tx, { action: 'platform.founder.bootstrap', outcome: 'success', actorType: 'system', targetType: 'user', targetId: id, metadata: { from: input.from ?? null } });
    return id;
  });
  services.permissions.invalidate('*');
  return { userId };
}
