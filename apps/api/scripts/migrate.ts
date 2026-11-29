/** Container entry point: applies migrations with the owner connection (DATABASE_ADMIN_URL). */
import { migrate } from '@af/db';

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) {
  console.error('DATABASE_ADMIN_URL is required');
  process.exit(1);
}
const appUser = process.env.DATABASE_APP_USER;
const appPassword = process.env.DATABASE_APP_PASSWORD;
const result = await migrate({
  adminUrl,
  appUser: appUser && appPassword ? { name: appUser, password: appPassword } : undefined,
  log: (l) => console.log(`[migrate] ${l}`),
});
console.log(`[migrate] ${result.applied.length} migration(s) applied, ${result.partitionsCreated} partition(s) created`);
