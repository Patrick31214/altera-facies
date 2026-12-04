/**
 * Build 6A · end-to-end stacks ONLY (CI, a developer's machine): connects Clínica Aurora's receiving
 * account at the payments-provider simulator (packages/testing/src/payments-simulator.ts) through the
 * real actions — `payments.account.connect` then `payments.account.refresh`, as the clinic's owner —
 * so the end-to-end suites charge patients, take payments and answer disputes deterministically.
 *
 * Needs PAYMENTS_SIMULATOR_URL and the simulator's test Stripe credentials; refused in production
 * (the payments router refuses the simulator there) and never run on a server. Idempotent.
 *   pnpm --filter @af/api exec tsx scripts/seed-payments-simulator.ts
 */
import { sql } from 'drizzle-orm';
import {
  MemoryChallengeStore,
  MemoryJobEnqueuer,
  MemoryMailer,
  MemoryObjectStorage,
  MemoryRealtime,
  NotConfiguredAiClient,
  PaymentsRouter,
  SpendGuard,
  defaultCoreConfig,
  executeAction,
  findUserIdByEmail,
  paymentsConfigFromEnv,
  registry,
  withPaymentsSimulator,
  type Services,
} from '@af/core';
import { newId, withContext } from '@af/db';
import { cliRuntime } from './runtime-lite';
import { seedActor } from './seed-build2/index';

if (!process.env.PAYMENTS_SIMULATOR_URL) {
  console.error(
    'PAYMENTS_SIMULATOR_URL is not set: this script only connects accounts at the test simulator.',
  );
  process.exit(1);
}
if (process.env.SERVER_ROLE) {
  console.error('Refused on a server: the payments simulator exists only in end-to-end stacks.');
  process.exit(1);
}

const rt = await cliRuntime();
const services: Services = {
  db: rt.db,
  crypto: rt.crypto,
  permissions: rt.permissions,
  mailer: new MemoryMailer(),
  config: defaultCoreConfig({
    environment: 'development',
    appUrl: process.env.PUBLIC_APP_URL ?? 'http://localhost:3000',
    secretKey: Buffer.from(process.env.SECRET_KEY ?? '', 'base64'),
  }),
  spend: new SpendGuard(rt.db),
  challenges: new MemoryChallengeStore(),
  payments: new PaymentsRouter(withPaymentsSimulator(paymentsConfigFromEnv(process.env), process.env)),
  now: () => new Date(),
  storage: new MemoryObjectStorage(),
  jobs: new MemoryJobEnqueuer(),
  realtime: new MemoryRealtime(),
  ai: new NotConfiguredAiClient(),
};

const org = await withContext(rt.db, { scope: 'system' }, (tx) =>
  tx.execute<{ id: string }>(
    sql`select id from organizations where slug = 'clinica-aurora' and deleted_at is null`,
  ),
);
const orgId = org.rows[0]?.id;
const ownerId = await withContext(rt.db, { scope: 'system' }, (tx) =>
  findUserIdByEmail(tx, rt.crypto, 'marina@aurora.local'),
);
if (!orgId || !ownerId) {
  console.error('Clínica Aurora is not there: run the development seed first (pnpm db:seed).');
  process.exit(1);
}

const owner = seedActor(ownerId);
async function run<T>(id: string, input: unknown): Promise<T> {
  const r = await executeAction(registry.get(id)!, input, {
    services,
    actor: owner,
    tenant: { orgId: orgId!, clinicId: null },
    request: { requestId: newId(), ip: '127.0.0.1', userAgent: 'e2e-payments-simulator', deviceUuid: null },
    locale: 'pt-BR',
  });
  return r.output as T;
}

interface Account {
  id: string;
  provider: string;
  status: string;
  chargesEnabled: boolean;
}
const list = await run<{ accounts: Account[] }>('payments.account.list', {});
let account = list.accounts.find((a) => a.provider === 'stripe' && a.status !== 'disconnected');
if (!account)
  account = (
    await run<{ account: Account }>('payments.account.connect', {
      provider: 'stripe',
      email: 'financeiro@aurora.local',
    })
  ).account;
account = await run<Account>('payments.account.refresh', { accountId: account.id });
if (account.status !== 'active' || !account.chargesEnabled) {
  console.error(
    `The simulated receiving account is ${account.status} (charges ${account.chargesEnabled ? 'on' : 'off'}).`,
  );
  process.exit(1);
}
console.log(`Clínica Aurora receives through the payments simulator (account ${account.id}).`);
await rt.database.close();
