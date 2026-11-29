import { inject } from 'vitest';
import pg from 'pg';

function withDb(url: string, db: string, user?: { name: string; password: string }): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) {
    u.username = encodeURIComponent(user.name);
    u.password = encodeURIComponent(user.password);
  }
  return u.toString();
}

let seq = 0;

/** A fresh, fully migrated database for one test file (cloned from the template). */
export async function cloneTestDatabase(prefix = 'f'): Promise<{ appUrl: string; adminUrl: string; name: string }> {
  const template = inject('templateDatabase');
  const server = inject('serverAdminUrl');
  const name = `${template}_${prefix}_${process.pid}_${++seq}`.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 63);
  const client = new pg.Client({ connectionString: server });
  await client.connect();
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await client.query(`create database ${name} template ${template}`);
        break;
      } catch (error) {
        // The template is briefly busy while another file clones it.
        if (attempt > 50 || !/being accessed by other users/.test(String(error))) throw error;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  } finally {
    await client.end();
  }
  return { name, appUrl: withDb(server, name, inject('appRole')), adminUrl: withDb(server, name) };
}
