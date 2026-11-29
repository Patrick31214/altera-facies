/** Writes the OpenAPI document generated from the action registry (input of the SDK generator). */
import { writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { buildOpenApi, registry } from '@af/core';

const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const target = new URL('../../../packages/sdk/openapi.json', import.meta.url);
writeFileSync(target, `${JSON.stringify(buildOpenApi(registry, { version }), null, 2)}\n`);
console.log(`wrote ${target.pathname}`);
