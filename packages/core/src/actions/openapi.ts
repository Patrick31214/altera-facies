import { z } from 'zod';
import { BRAND_NAME } from '@af/config/brand';
import { ERROR_CODES } from '../errors';
import { permissionDefinition } from '../permissions/catalog';
import type { ActionRegistry } from './registry';
import { pathParams } from './registry';
import type { AnyAction } from './types';

type JsonSchema = Record<string, unknown>;

function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  const out = z.toJSONSchema(schema, { target: 'draft-2020-12', io, unrepresentable: 'any' }) as JsonSchema;
  delete out.$schema;
  return out;
}

function objectSchemaWithout(action: AnyAction, omit: string[]): JsonSchema {
  const shape = { ...action.input.shape } as Record<string, z.ZodType>;
  for (const key of omit) delete shape[key];
  return jsonSchema(z.object(shape), 'input');
}

const operationIdOf = (id: string) => id.replace(/\.([a-z])/g, (_, c: string) => c.toUpperCase()).replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** OpenAPI 3.1 document generated from the action registry (served at /v1/openapi.json). */
export function buildOpenApi(registry: ActionRegistry, options: { version: string; serverUrl?: string }): JsonSchema {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const action of registry.all()) {
    const params = pathParams(action.path);
    const shape = action.input.shape as Record<string, z.ZodType>;
    const parameters: unknown[] = params.map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: jsonSchema(shape[name] as z.ZodType, 'input'),
    }));
    let requestBody: unknown;
    if (action.method === 'GET' || action.method === 'DELETE') {
      for (const [name, schema] of Object.entries(shape)) {
        if (params.includes(name)) continue;
        parameters.push({ name, in: 'query', required: !schema.safeParse(undefined).success, schema: jsonSchema(schema, 'input') });
      }
    } else if (action.rawBody) {
      // Build 2: binary bodies (upload parts); the other inputs travel as headers.
      for (const [name, header] of Object.entries(action.rawBody.headers ?? {})) {
        const schema = shape[name] as z.ZodType;
        parameters.push({ name: header, in: 'header', required: !schema.safeParse(undefined).success, schema: jsonSchema(schema, 'input') });
      }
      requestBody = { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary', maxLength: action.rawBody.maxBytes } } } };
    } else {
      requestBody = {
        required: true,
        content: { 'application/json': { schema: objectSchemaWithout(action, params) } },
      };
    }
    if (action.tenant !== 'none') {
      const required = action.tenant === 'organization' || action.tenant === 'clinic';
      parameters.push({ $ref: '#/components/parameters/OrgId', ...(required ? {} : {}) });
      if (action.tenant === 'clinic' || action.tenant === 'optional') parameters.push({ $ref: '#/components/parameters/ClinicId' });
    }
    if (action.method !== 'GET') parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    const status = String(action.successStatus ?? (action.method === 'POST' ? 201 : 200));
    const responses: Record<string, unknown> = {
      [status]:
        status === '204'
          ? { description: 'No content' }
          : { description: 'OK', content: { 'application/json': { schema: jsonSchema(action.output, 'output') } } },
      default: { $ref: '#/components/responses/Error' },
    };
    const security =
      action.auth === 'public' ? [] : [{ sessionCookie: [], csrfHeader: [] }, { bearerToken: [], deviceId: [] }];
    const def = action.permission ? permissionDefinition(action.permission) : undefined;
    paths[action.path] ??= {};
    paths[action.path]![action.method.toLowerCase()] = {
      operationId: operationIdOf(action.id),
      summary: action.summary['pt-BR'],
      description: action.summary.en,
      tags: action.tags,
      parameters,
      ...(requestBody ? { requestBody } : {}),
      responses,
      security,
      'x-action-id': action.id,
      'x-permission': action.permission,
      'x-step-up': action.stepUp ?? def?.sensitive ?? false,
      'x-ai-policy': action.ai,
      'x-spend-meter': action.spend?.meter ?? null,
      'x-audit': action.audit,
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: `${BRAND_NAME} API`,
      version: options.version,
      description: `REST API generated from the ${BRAND_NAME} action registry. Times are ISO 8601 UTC; money is integer cents plus an ISO 4217 currency; pagination is keyset (limit + cursor).`,
    },
    servers: [{ url: options.serverUrl ?? '/v1' }],
    paths,
    components: {
      securitySchemes: {
        sessionCookie: { type: 'apiKey', in: 'cookie', name: '__Host-af_session' },
        csrfHeader: { type: 'apiKey', in: 'header', name: 'X-CSRF-Token' },
        bearerToken: { type: 'http', scheme: 'bearer' },
        deviceId: { type: 'apiKey', in: 'header', name: 'X-Device-Id' },
      },
      parameters: {
        OrgId: { name: 'X-Org-Id', in: 'header', required: false, schema: { type: 'string', format: 'uuid' } },
        ClinicId: { name: 'X-Clinic-Id', in: 'header', required: false, schema: { type: 'string', format: 'uuid' } },
        IdempotencyKey: { name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string', maxLength: 255 } },
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message', 'details', 'requestId'],
              properties: {
                code: { type: 'string', enum: Object.keys(ERROR_CODES) },
                message: { type: 'string' },
                details: { type: 'object', additionalProperties: true },
                requestId: { type: 'string' },
              },
            },
          },
        },
      },
      responses: {
        Error: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    },
  };
}

/** Tool name for an action id (Anthropic tool names: ^[a-zA-Z0-9_-]{1,64}$). */
export function toolNameOf(actionId: string): string {
  return actionId.replace(/\./g, '__');
}

export function actionIdOfTool(toolName: string): string {
  return toolName.replace(/__/g, '.');
}

export interface AiToolSchema {
  readonly name: string;
  readonly description: string;
  readonly input_schema: JsonSchema;
  /** 'read': the AI may call it; 'propose': calling it only creates a proposal a human confirms. */
  readonly policy: 'read' | 'propose';
  readonly actionId: string;
}

/** AI tool schemas for every action the AI may read or propose (law 9). */
export function buildAiTools(registry: ActionRegistry, filter: (action: AnyAction) => boolean = () => true): AiToolSchema[] {
  return registry
    .all()
    .filter((a) => a.ai !== 'never' && filter(a))
    .map((a) => ({
      name: toolNameOf(a.id),
      actionId: a.id,
      policy: a.ai as 'read' | 'propose',
      description:
        a.ai === 'propose'
          ? `${a.summary.en}. Creates a proposal only: nothing runs until a permitted person confirms it.`
          : a.summary.en,
      input_schema: jsonSchema(a.input, 'input'),
    }));
}
