import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { registry } from '../registry';
import { ActionRegistry } from './registry';
import { defineAction } from './define';
import { actionIdOfTool, buildAiTools, buildOpenApi, toolNameOf } from './openapi';
import { L } from '../i18n/index';
import { BRAND_NAME } from '@af/config/brand';

describe('action registry (law 9)', () => {
  const all = registry.all();

  it('registers every capability once, permission-gated, with stable ids', () => {
    expect(all.length).toBeGreaterThan(100);
    for (const a of all) {
      if (a.auth === 'session') expect(a.permission, a.id).not.toBeNull();
      if (a.method !== 'GET' && a.auth === 'session') expect(['mutation', 'read', 'none'], a.id).toContain(a.audit);
      expect(a.summary['pt-BR'] && a.summary.en && a.summary.es, a.id).toBeTruthy();
    }
    // Mutations by signed-in people are always audited (law 16), except where a nested
    // action or the auth step records the event itself.
    const unaudited = all.filter((a) => a.auth === 'session' && a.method !== 'GET' && a.audit === 'none').map((a) => a.id);
    expect(unaudited.sort()).toEqual(['account.security.passkey_options', 'ai.proposal.confirm', 'auth.step_up.passkey_options']);
  });

  it('the AI can only read GETs and propose mutations; money switches and auth are never exposed', () => {
    for (const a of all) {
      if (a.ai === 'read') expect(a.method, a.id).toBe('GET');
      if (a.id.startsWith('auth.') || a.id.startsWith('platform.kill_switch') || a.id === 'platform.user.manage') expect(a.ai, a.id).toBe('never');
    }
  });

  it('generates a valid OpenAPI 3.1 document', () => {
    const doc = buildOpenApi(registry, { version: '1.0.0' }) as { openapi: string; paths: Record<string, Record<string, { operationId: string; 'x-permission': string | null; parameters: unknown[]; requestBody?: unknown }>> };
    expect(doc.openapi).toBe('3.1.0');
    const ops = Object.values(doc.paths).flatMap((p) => Object.values(p));
    expect(ops.length).toBe(all.length);
    expect(new Set(ops.map((o) => o.operationId)).size).toBe(ops.length);
    const createPlan = doc.paths['/founder/plans']!.post!;
    expect(createPlan['x-permission']).toBe('platform.plan.manage');
    expect(createPlan.requestBody).toBeDefined();
    const getMember = doc.paths['/team/members/{userId}']!.get!;
    expect(JSON.stringify(getMember.parameters)).toContain('"in":"path"');
    expect((doc as unknown as { info: { title: string } }).info.title).toBe(`${BRAND_NAME} API`);
  });

  it('maps tool names both ways', () => {
    const tools = buildAiTools(registry);
    expect(tools.every((t) => t.policy === 'read' || t.policy === 'propose')).toBe(true);
    expect(actionIdOfTool(toolNameOf('platform.usage_price.set'))).toBe('platform.usage_price.set');
  });

  it('refuses invalid definitions', () => {
    const base = {
      summary: L('a', 'a', 'a'),
      tags: [],
      tenant: 'none' as const,
      input: z.object({ id: z.string() }),
      output: z.object({}),
      audit: 'none' as const,
      handler: () => Promise.resolve({}),
    };
    const r = () => new ActionRegistry();
    expect(() => r().register(defineAction({ ...base, id: 'Bad Id', method: 'GET', path: '/x', auth: 'public', permission: null, ai: 'never' }) as never)).toThrow(/invalid action id/);
    expect(() => r().register(defineAction({ ...base, id: 'a.b', method: 'GET', path: '/x', auth: 'session', permission: null, ai: 'never' }) as never)).toThrow(/law 4/);
    expect(() => r().register(defineAction({ ...base, id: 'a.b', method: 'GET', path: '/x', auth: 'session', permission: 'nope.nope.nope', ai: 'never' }) as never)).toThrow(/unknown permission/);
    expect(() => r().register(defineAction({ ...base, id: 'a.b', method: 'POST', path: '/x', auth: 'session', permission: 'team.member.read', ai: 'read' }) as never)).toThrow(/read-only/);
    expect(() => r().register(defineAction({ ...base, id: 'a.b', method: 'GET', path: '/x', auth: 'public', permission: null, ai: 'read' }) as never)).toThrow(/only session/);
    expect(() => r().register(defineAction({ ...base, id: 'a.b', method: 'GET', path: '/x/{other}', auth: 'public', permission: null, ai: 'never' }) as never)).toThrow(/path param/);
    const ok = defineAction({ ...base, id: 'a.b', method: 'GET', path: '/x/{id}', auth: 'public', permission: null, ai: 'never' });
    expect(() => r().register(ok as never, { ...ok, id: 'a.c' } as never)).toThrow(/duplicate route/);
    expect(() => r().register(ok as never, ok as never)).toThrow(/duplicate action/);
    expect(r().register(ok as never).route('GET', '/x/{id}')?.id).toBe('a.b');
  });
});
