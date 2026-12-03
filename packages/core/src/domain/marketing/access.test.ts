import { describe, expect, it } from 'vitest';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { assertClinicOfOrg, canUnit, requireUnit } from './access';

const ORG = '0190a000-0000-7000-8000-000000000001';
const UNIT = '0190a000-0000-7000-8000-000000000002';
const OTHER = '0190a000-0000-7000-8000-000000000003';

type Scope = { kind: 'clinic'; orgId: string; clinicId: string } | { kind: 'organization'; orgId: string };

function ctx(grants: Record<string, (s: Scope) => boolean> | null) {
  return {
    tenant: { orgId: ORG, clinicId: UNIT },
    perms: grants ? { can: (key: string, s: Scope) => grants[key]?.(s) ?? false } : null,
  } as unknown as Pick<ActionContext, 'perms' | 'tenant'>;
}

describe('canUnit / requireUnit (default deny)', () => {
  const unitOnly = ctx({ 'marketing.segment.read': (s) => s.kind === 'clinic' && s.clinicId === UNIT });
  const orgWide = ctx({ 'marketing.segment.read': (s) => s.orgId === ORG });

  it('checks the unit of the record', () => {
    expect(canUnit(unitOnly, 'marketing.segment.read', UNIT)).toBe(true);
    expect(canUnit(unitOnly, 'marketing.segment.read', OTHER)).toBe(false);
    expect(canUnit(orgWide, 'marketing.segment.read', OTHER)).toBe(true);
  });

  it('records of the whole organization need the permission organization-wide', () => {
    expect(canUnit(unitOnly, 'marketing.segment.read', null)).toBe(false);
    expect(canUnit(orgWide, 'marketing.segment.read', null)).toBe(true);
  });

  it('denies unknown permissions and requests without permissions', () => {
    expect(canUnit(orgWide, 'marketing.campaign.send', UNIT)).toBe(false);
    expect(canUnit(ctx(null), 'marketing.segment.read', UNIT)).toBe(false);
  });

  it('requireUnit throws permission_denied naming the permission', () => {
    expect(() => requireUnit(unitOnly, 'marketing.segment.read', UNIT)).not.toThrow();
    try {
      requireUnit(unitOnly, 'marketing.segment.read', OTHER);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('permission_denied');
      expect((error as AppError).details).toEqual({ permission: 'marketing.segment.read' });
    }
  });
});

describe('assertClinicOfOrg', () => {
  const withRows = (rows: unknown[]) =>
    ({
      tenant: { orgId: ORG, clinicId: UNIT },
      tx: { select: () => ({ from: () => ({ where: () => Promise.resolve(rows) }) }) },
    }) as unknown as Pick<ActionContext, 'tx' | 'tenant'>;

  it('passes for a unit of the organization', async () => {
    await expect(assertClinicOfOrg(withRows([{ id: UNIT }]), UNIT)).resolves.toBeUndefined();
  });

  it('a unit of another organization (or archived) is not found', async () => {
    await expect(assertClinicOfOrg(withRows([]), OTHER)).rejects.toMatchObject({ code: 'not_found', details: { resource: 'clinic' } });
  });
});
