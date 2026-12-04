import type { PaymentsConfig } from './router';

/**
 * Build 6A · end-to-end stacks only: PAYMENTS_SIMULATOR_URL points the Stripe adapter at the
 * payments-provider simulator of the test tooling (packages/testing/src/payments-simulator.ts)
 * instead of the real provider, so a clinic's receiving account and its charges run end to end
 * without real money. Refused in production (NODE_ENV or SERVER_ROLE) and with live keys: the
 * process does not start.
 */
export function withPaymentsSimulator(
  config: PaymentsConfig,
  env: Readonly<Record<string, string | undefined>>,
): PaymentsConfig {
  const url = env.PAYMENTS_SIMULATOR_URL?.trim();
  if (!url) return config;
  if (env.NODE_ENV === 'production' || env.SERVER_ROLE === 'production') {
    throw new Error(
      'PAYMENTS_SIMULATOR_URL is test tooling and is refused in production: remove it from the environment.',
    );
  }
  if (!config.stripe || !config.stripe.secretKey.startsWith('sk_test_')) {
    throw new Error(
      'PAYMENTS_SIMULATOR_URL needs test Stripe credentials (STRIPE_SECRET_KEY=sk_test_…, STRIPE_WEBHOOK_SECRET).',
    );
  }
  return { ...config, stripe: { ...config.stripe, apiBase: url.replace(/\/+$/, '') } };
}
