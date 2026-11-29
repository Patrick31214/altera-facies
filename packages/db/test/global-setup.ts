import { createDatabase, startPostgres, type PostgresHandle } from '@af/testing';
import type { TestProject } from 'vitest/node';
import { migrate } from '../src/migrate';

/**
 * Starts (or connects to) PostgreSQL 17, creates a fresh database, applies every migration
 * and a login role for the runtime (af_app), then exposes both URLs to the tests.
 * Reusable by other packages: import '@af/db/test-setup'.
 */
let handle: PostgresHandle | undefined;

export const APP_ROLE = { name: 'af_app_test', password: 'af_app_test_pw' };

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  handle = await startPostgres();
  const name = `af_test_${process.pid}_${Date.now().toString(36)}`;
  await createDatabase(handle.adminUrl, name);
  const adminUrl = handle.urlFor(name);
  await migrate({ adminUrl, appUser: APP_ROLE });
  project.provide('adminDatabaseUrl', adminUrl);
  project.provide('appDatabaseUrl', handle.urlFor(name, APP_ROLE));
  return async () => {
    await handle?.stop();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    adminDatabaseUrl: string;
    appDatabaseUrl: string;
  }
}
