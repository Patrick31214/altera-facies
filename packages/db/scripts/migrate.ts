import { migrate } from '../src/migrate';

const adminUrl = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
if (!adminUrl) {
  console.error('DATABASE_ADMIN_URL (owner connection) is required.');
  process.exit(1);
}
const appUserName = process.env.DATABASE_APP_USER;
const appUserPassword = process.env.DATABASE_APP_PASSWORD;

const result = await migrate({
  adminUrl,
  appUser: appUserName && appUserPassword ? { name: appUserName, password: appUserPassword } : undefined,
  log: (line) => console.log(`[migrate] ${line}`),
});
console.log(
  `[migrate] done: ${result.applied.length} migration(s) applied, ${result.partitionsCreated} partition(s) created.`,
);
