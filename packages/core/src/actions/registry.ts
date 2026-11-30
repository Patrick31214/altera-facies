import { permissionDefinition } from '../permissions/catalog';
import { registerMessages } from '../i18n/index';
import type { AnyAction, HttpMethod } from './types';

/** Every capability, defined once. The REST API, OpenAPI, the SDK and AI tools derive from it. */
export class ActionRegistry {
  private readonly byId = new Map<string, AnyAction>();
  private readonly byRoute = new Map<string, AnyAction>();

  register(...actions: AnyAction[]): this {
    for (const action of actions) {
      if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(action.id)) throw new Error(`invalid action id ${action.id}`);
      if (this.byId.has(action.id)) throw new Error(`duplicate action ${action.id}`);
      const route = `${action.method} ${action.path}`;
      if (this.byRoute.has(route)) throw new Error(`duplicate route ${route} (${action.id})`);
      if (action.permission !== null && !permissionDefinition(action.permission)) {
        throw new Error(`action ${action.id} requires unknown permission ${action.permission}`);
      }
      if (action.permission === null && action.auth === 'session') {
        throw new Error(`action ${action.id}: session actions must be permission-gated (law 4)`);
      }
      if (action.auth === 'patient') {
        // Build 2: patient actions use a self-service portal permission and are never exposed to the AI.
        const def = action.permission ? permissionDefinition(action.permission) : undefined;
        if (!def?.selfService) throw new Error(`action ${action.id}: patient actions need a self-service permission`);
        if (action.ai !== 'never') throw new Error(`action ${action.id}: patient actions are never exposed to the AI`);
      }
      if (action.ai !== 'never' && action.auth !== 'session') {
        throw new Error(`action ${action.id}: only session actions can be exposed to the AI`);
      }
      if (action.ai === 'read' && action.method !== 'GET') {
        throw new Error(`action ${action.id}: the AI may only call read-only (GET) actions directly`);
      }
      for (const param of pathParams(action.path)) {
        if (!(param in action.input.shape)) throw new Error(`action ${action.id}: path param {${param}} missing from input`);
      }
      this.byId.set(action.id, action);
      this.byRoute.set(route, action);
      registerMessages({ [`actions.${action.id}`]: action.summary });
    }
    return this;
  }

  get(id: string): AnyAction | undefined {
    return this.byId.get(id);
  }

  route(method: HttpMethod, path: string): AnyAction | undefined {
    return this.byRoute.get(`${method} ${path}`);
  }

  all(): AnyAction[] {
    return [...this.byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
}

export function pathParams(path: string): string[] {
  return [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
}
