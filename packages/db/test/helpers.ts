import { inject } from 'vitest';
import pg from 'pg';
import { createDatabase, type Database } from '../src/client';

export function adminPool(): pg.Pool {
  return new pg.Pool({ connectionString: inject('adminDatabaseUrl'), max: 4 });
}

export function appDatabase(): Database {
  return createDatabase({ url: inject('appDatabaseUrl'), max: 6, applicationName: 'af-test' });
}
