import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLINIC_MODULES } from './modules';

/** The permission keys of the catalog, read from the generated docs/permissions.md. */
const catalog = new Set(
  [...readFileSync(join(import.meta.dirname, '../../../../../docs/permissions.md'), 'utf8').matchAll(/^\| `([a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+)` \|/gm)].map((m) => m[1]),
);

describe('clinic modules in the navigation', () => {
  it('reads the permission catalog', () => {
    expect(catalog.size).toBeGreaterThan(100);
    expect(catalog.has('patients.patient.read')).toBe(true);
  });

  it('gates every module but the Daily Briefing on permissions that exist', () => {
    for (const m of CLINIC_MODULES) {
      if (m.slug === 'inicio') {
        expect(m.anyOf).toBeUndefined();
        continue;
      }
      expect(m.anyOf?.length, m.slug).toBeGreaterThan(0);
      for (const key of m.anyOf ?? []) expect(catalog.has(key), `${m.slug}: ${key}`).toBe(true);
    }
  });
});
