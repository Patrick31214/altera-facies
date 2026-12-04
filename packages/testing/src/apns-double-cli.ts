/**
 * Build 5B · runs the local APNs double for the iOS contract and UI test jobs:
 *   APNS_DOUBLE_PORT=4300 APNS_DOUBLE_PUBLIC_KEY_FILE=… APNS_KEY_ID=… APNS_TEAM_ID=… APNS_TOPICS=… tsx packages/testing/src/apns-double-cli.ts
 * The API and worker point at it with APNS_ENDPOINT=http://127.0.0.1:4300 (never in production).
 */
import { readFileSync } from 'node:fs';
import { startApnsDouble } from './apns-double';

const env = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
};
const double = await startApnsDouble({
  publicKeyPem: readFileSync(env('APNS_DOUBLE_PUBLIC_KEY_FILE'), 'utf8'),
  keyId: env('APNS_KEY_ID'),
  teamId: env('APNS_TEAM_ID'),
  topics: env('APNS_TOPICS')
    .split(',')
    .map((s) => s.trim()),
  port: Number(process.env.APNS_DOUBLE_PORT ?? 4300),
  unregistered: (process.env.APNS_DOUBLE_UNREGISTERED ?? '').split(',').filter(Boolean),
});
process.stdout.write(`APNs double listening on ${double.url}\n`);
