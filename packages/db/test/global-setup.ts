import { createDatabase, startPostgres, type PostgresHandle } from '@af/testing';
import type { TestProject } from 'vitest/node';
import { migrate } from '../src/migrate';

/**
 * Starts (or connects to) PostgreSQL 17, migrates a template database once, and exposes
 * URLs to the tests. Test files that need isolation clone the template (CREATE DATABASE …
 * TEMPLATE …), which takes milliseconds. Reusable by other packages: '@af/db/test-setup'.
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
  project.provide('templateDatabase', name);
  project.provide('serverAdminUrl', handle.adminUrl);
  project.provide('appRole', APP_ROLE);
  return async () => {
    await handle?.stop();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    adminDatabaseUrl: string;
    appDatabaseUrl: string;
    templateDatabase: string;
    serverAdminUrl: string;
    appRole: { name: string; password: string };
  }
}
