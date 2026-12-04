import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { dbErrorCode } from '../src/errors';
import { newId } from '../src/ids';
import { MIGRATIONS_DIR, migrate } from '../src/migrate';

/**
 * Build 3B · migration 0310 on a database that already holds face processing of patients: every row is linked to
 * the face-capture consent that was in force when it was created; rows without one are kept (never deleted or
 * given a consent they did not have), marked as legacy, and stay updatable and soft-deletable.
 */
const name = `af_mig0310_${process.pid}_${Date.now().toString(36)}`;
const before = mkdtempSync(join(tmpdir(), 'af-mig0310-'));
let db: pg.Client;

const ids = {
  org: newId(),
  clinic: newId(),
  withConsent: newId(),
  consentLater: newId(),
  noConsent: newId(),
  consent: newId(),
  revoked: newId(),
  late: newId(),
  a1: newId(),
  a2: newId(),
  a3: newId(),
  r1: newId(),
  r2: newId(),
  builtin: newId(),
};

function urlOf(database: string): string {
  const u = new URL(inject('serverAdminUrl'));
  u.pathname = `/${database}`;
  return u.toString();
}

beforeAll(async () => {
  for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0310'))
    copyFileSync(join(MIGRATIONS_DIR, f), join(before, f));
  const server = new pg.Client({ connectionString: inject('serverAdminUrl') });
  await server.connect();
  await server.query(`create database ${name}`);
  await server.end();
  await migrate({ adminUrl: urlOf(name), migrationsDir: before });
  db = new pg.Client({ connectionString: urlOf(name) });
  await db.connect();
  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);
  await q(`insert into organizations (id, name, slug) values ($1, 'Mig', $2)`, [
    ids.org,
    `mig-${ids.org.slice(-8)}`,
  ]);
  await q(`insert into clinics (id, organization_id, name, slug) values ($1, $2, 'Unit', 'unit')`, [
    ids.clinic,
    ids.org,
  ]);
  for (const [i, p] of [ids.withConsent, ids.consentLater, ids.noConsent].entries()) {
    await q(
      `insert into patients (id, organization_id, record_number, subject_ref, full_name_ciphertext) values ($1, $2, $3, $4, 'ct')`,
      [p, ids.org, i + 1, `mig${p.replace(/-/g, '')}`],
    );
  }
  const consent = `insert into patient_consents (id, patient_id, organization_id, purpose, text_version, method, granted_at, revoked_at) values ($1, $2, $3, $4, 'v1', 'attested', $5, $6)`;
  await q(consent, [ids.consent, ids.withConsent, ids.org, 'face_capture', '2026-01-01T00:00:00Z', null]);
  // A newer consent that was already revoked when the analysis ran, and one of another purpose: neither counts.
  await q(consent, [
    ids.revoked,
    ids.withConsent,
    ids.org,
    'face_capture',
    '2026-01-15T00:00:00Z',
    '2026-01-20T00:00:00Z',
  ]);
  await q(consent, [newId(), ids.withConsent, ids.org, 'photo_capture', '2026-01-02T00:00:00Z', null]);
  // Granted only after the analysis below.
  await q(consent, [ids.late, ids.consentLater, ids.org, 'face_capture', '2026-03-01T00:00:00Z', null]);
  const analysis = `insert into face_analyses (id, organization_id, clinic_id, patient_id, kind, state, created_at) values ($1, $2, $3, $4, 'face_ai', $5, $6)`;
  await q(analysis, [ids.a1, ids.org, ids.clinic, ids.withConsent, 'succeeded', '2026-02-01T00:00:00Z']);
  await q(analysis, [ids.a2, ids.org, ids.clinic, ids.consentLater, 'queued', '2026-02-01T00:00:00Z']);
  await q(analysis, [ids.a3, ids.org, ids.clinic, ids.noConsent, 'failed', '2026-02-01T00:00:00Z']);
  const recon = `insert into face_reconstructions (id, organization_id, clinic_id, patient_id, source, created_at) values ($1, $2, $3, $4, 'patient_photos', $5)`;
  await q(recon, [ids.r1, ids.org, ids.clinic, ids.withConsent, '2026-02-01T00:00:00Z']);
  await q(recon, [ids.r2, ids.org, ids.clinic, ids.noConsent, '2026-02-01T00:00:00Z']);
  await q(
    `insert into face_reconstructions (id, source, state, fidelity) values ($1, 'model_female', 'succeeded', 'reference')`,
    [ids.builtin],
  );
  // Now the rule arrives.
  await migrate({ adminUrl: urlOf(name) });
});

afterAll(async () => {
  await db?.end();
  rmSync(before, { recursive: true, force: true });
  const server = new pg.Client({ connectionString: inject('serverAdminUrl') });
  await server.connect();
  await server.query(`drop database if exists ${name} with (force)`);
  await server.end();
});

describe('migration 0310 on existing face processing', () => {
  it('links each row to the consent in force when it was created, and marks the others as legacy', async () => {
    const a = await db.query<{ id: string; consent_id: string | null; consent_legacy: boolean }>(
      `select id, consent_id, consent_legacy from face_analyses order by id`,
    );
    const byId = Object.fromEntries(a.rows.map((r) => [r.id, r]));
    expect(byId[ids.a1]).toMatchObject({ consent_id: ids.consent, consent_legacy: false });
    expect(byId[ids.a2]).toMatchObject({ consent_id: null, consent_legacy: true });
    expect(byId[ids.a3]).toMatchObject({ consent_id: null, consent_legacy: true });
    const r = await db.query<{ id: string; consent_id: string | null; consent_legacy: boolean }>(
      `select id, consent_id, consent_legacy from face_reconstructions`,
    );
    const rec = Object.fromEntries(r.rows.map((x) => [x.id, x]));
    expect(rec[ids.r1]).toMatchObject({ consent_id: ids.consent, consent_legacy: false });
    expect(rec[ids.r2]).toMatchObject({ consent_id: null, consent_legacy: true });
    expect(rec[ids.builtin]).toMatchObject({ consent_id: null, consent_legacy: false });
    // Nothing was deleted.
    expect((await db.query(`select 1 from face_analyses`)).rowCount).toBe(3);
  });

  it('keeps legacy rows workable: the runner finishes them, they soft-delete and restore', async () => {
    await db.query(`update face_analyses set state = 'running' where id = $1`, [ids.a2]);
    await db.query(`update face_analyses set deleted_at = now(), deletion_reason = 'teste' where id = $1`, [
      ids.a3,
    ]);
    await db.query(`update face_analyses set deleted_at = null, deletion_reason = null where id = $1`, [
      ids.a3,
    ]);
    await db.query(`update face_reconstructions set state = 'failed' where id = $1`, [ids.r2]);
    // A legacy row may later be linked to a consent; the mark cannot be dropped while it has none.
    await expect(
      db.query(`update face_analyses set consent_legacy = false where id = $1`, [ids.a3]),
    ).rejects.toSatisfy((e: unknown) => dbErrorCode(e) === 'check_violation');
    await db.query(`update face_analyses set consent_id = $2, consent_legacy = false where id = $1`, [
      ids.a2,
      ids.late,
    ]);
  });

  it('refuses new rows without a consent and never lets the legacy mark be set again', async () => {
    const isCheck = (e: unknown) => dbErrorCode(e) === 'check_violation';
    await expect(
      db.query(
        `insert into face_analyses (id, organization_id, clinic_id, patient_id, kind) values ($1, $2, $3, $4, 'face_ai')`,
        [newId(), ids.org, ids.clinic, ids.noConsent],
      ),
    ).rejects.toSatisfy(isCheck);
    await expect(
      db.query(
        `insert into face_analyses (id, organization_id, clinic_id, patient_id, kind, consent_legacy) values ($1, $2, $3, $4, 'face_ai', true)`,
        [newId(), ids.org, ids.clinic, ids.noConsent],
      ),
    ).rejects.toSatisfy(isCheck);
    await expect(
      db.query(`update face_analyses set consent_legacy = true where id = $1`, [ids.a2]),
    ).rejects.toSatisfy(isCheck);
    await expect(
      db.query(
        `insert into face_reconstructions (id, organization_id, clinic_id, patient_id, source) values ($1, $2, $3, $4, 'patient_scan')`,
        [newId(), ids.org, ids.clinic, ids.noConsent],
      ),
    ).rejects.toSatisfy(isCheck);
    await db.query(
      `insert into face_analyses (id, organization_id, clinic_id, patient_id, kind, consent_id) values ($1, $2, $3, $4, 'photo_check', $5)`,
      [newId(), ids.org, ids.clinic, ids.withConsent, ids.consent],
    );
  });
});
