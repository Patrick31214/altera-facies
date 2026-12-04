import type { Browser, Page } from '@playwright/test';
import { DEV, acceptInvitationAsNewAccount, expect, signIn, unique } from './fixtures';

/**
 * Build 6A · the payments-provider simulator of the end-to-end stack (packages/testing/src/payments-simulator.ts):
 * Clínica Aurora receives through it (apps/api/scripts/seed-payments-simulator.ts), the patient "pays" on its
 * checkout page, and it notifies the API with signed webhooks, like the real provider. Test tooling only.
 */
export const SIMULATOR_URL = (process.env.PAYMENTS_SIMULATOR_URL ?? 'http://127.0.0.1:3008').replace(
  /\/+$/,
  '',
);
const SIMULATOR_KEY = process.env.STRIPE_SECRET_KEY ?? 'sk_test_simulator';

/** A checkout session as the simulator holds it (Stripe's shape). */
export async function simulatorSession(
  checkoutUrl: string,
): Promise<{ id: string; payment_status: string; payment_intent: string | null }> {
  const id = /\/sim\/checkout\/(cs_sim_\w+)/.exec(checkoutUrl)?.[1];
  expect(id, `not a simulator checkout URL: ${checkoutUrl}`).toBeTruthy();
  const res = await fetch(`${SIMULATOR_URL}/v1/checkout/sessions/${id}`, {
    headers: { authorization: `Bearer ${SIMULATOR_KEY}` },
  });
  expect(res.ok, `simulator: ${res.status}`).toBeTruthy();
  return (await res.json()) as { id: string; payment_status: string; payment_intent: string | null };
}

/** The cardholder disputes a paid charge at the bank: the simulated provider notifies the platform. */
export async function disputeAtSimulator(paymentIntent: string): Promise<{ id: string }> {
  const res = await fetch(`${SIMULATOR_URL}/sim/disputes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paymentIntent }),
  });
  const body = await res.text();
  expect(res.ok, `simulator: ${res.status} ${body}`).toBeTruthy();
  return JSON.parse(body) as { id: string };
}

/** The headers of a state-changing API call made from a signed-in page. */
export async function csrfHeaders(
  page: Page,
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  const csrf =
    (await page.context().cookies()).find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')
      ?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(csrf), 'content-type': 'application/json', ...extra };
}

/**
 * A brand-new clinic of its own (registered by the Founder, accepted by its owner with password and
 * mandatory 2FA) in a fresh browser: nothing connected, nothing subscribed. Returns the owner's page.
 */
export async function newClinicOwner(
  browser: Browser,
  label: string,
): Promise<{ page: Page; email: string; clinic: string; close: () => Promise<void> }> {
  const founderContext = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  const founder = await founderContext.newPage();
  await signIn(founder, DEV.founder);
  const id = unique();
  const clinic = `Clínica ${label} ${id}`;
  const email = `dona.${id}@${label.toLowerCase().replace(/[^a-z]/g, '')}.test`;
  const res = await founder.request.post('/v1/founder/organizations', {
    headers: await csrfHeaders(founder),
    data: {
      name: clinic,
      clinics: [{ name: `${clinic} Centro`, city: 'São Paulo', region: 'SP' }],
      owner: { email, displayName: `Dra. ${label}` },
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const { ownerInvitationLink } = (await res.json()) as { ownerInvitationLink: string };
  await founderContext.close();

  const context = await browser.newContext({
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await acceptInvitationAsNewAccount(page, ownerInvitationLink, email);
  return { page, email, clinic, close: () => context.close() };
}
