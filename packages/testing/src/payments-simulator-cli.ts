import { startPaymentsSimulatorFromEnv } from './payments-simulator';

/**
 * Runs the payments-provider simulator for an end-to-end stack (CI, a developer's machine):
 *   PAYMENTS_SIMULATOR_URL=http://127.0.0.1:3008 STRIPE_WEBHOOK_SECRET=whsec_… \
 *     pnpm exec tsx packages/testing/src/payments-simulator-cli.ts
 * Refused when NODE_ENV or SERVER_ROLE is "production".
 */
const sim = await startPaymentsSimulatorFromEnv();
process.stdout.write(`payments simulator listening on ${process.env.PAYMENTS_SIMULATOR_URL}\n`);
const stop = () => {
  if (sim.webhookFailures.length)
    console.error(`webhooks the API refused:\n${sim.webhookFailures.join('\n')}`);
  void sim.stop().then(() => process.exit(0));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
