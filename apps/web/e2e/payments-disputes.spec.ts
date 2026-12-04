import type { Browser, Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique, useUnit } from './fixtures';
import { SIMULATOR_URL, csrfHeaders, disputeAtSimulator, simulatorSession } from './simulator';

/**
 * Build 4 — /financeiro/recebimentos: the clinic's disputes and payouts. The development seed
 * (apps/api/scripts/seed-payments.ts) gives Clínica Aurora a dispute waiting for a response, a
 * dispute already won, a paid payout and a failed one. The owner filters the disputes (the filter
 * lives in the URL), opens a dispute in a sheet with its own URL, answers it with the evidence
 * ("Alterações salvas", back to the list where it was), and opens a payout.
 *
 * Build 6A · the dispute answered here is the test's own, on every run: a patient charge is created on
 * Aurora's receiving account at the payments simulator, paid on its checkout page, and disputed by the
 * cardholder; the simulated provider notifies the platform (signed webhooks) exactly like Stripe, and
 * the evidence goes back to it.
 */
test.describe.configure({ mode: 'serial' });

interface Disputes {
  items: { id: string; status: string; description: string }[];
}
interface Payouts {
  items: { id: string; status: string; amountCents: number; currency: string }[];
}

let page: Page;
let headers: Record<string, string>;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  await signIn(page, DEV.owner);
  const unit = await useUnit(page);
  headers = { 'x-org-id': unit.orgId };
});

test.afterAll(async () => {
  await page.context().close();
});

const disputes = async () => (await (await page.request.get('/v1/org/payments/disputes', { headers })).json()) as Disputes;

test('lists open disputes by default and every dispute with the filter in the URL', async () => {
  await page.goto('/financeiro/recebimentos');
  const card = page.locator('#disputas');
  await expect(card.getByText('Disputas', { exact: true }).first()).toBeVisible();
  const all = await disputes();
  const open = all.items.filter((d) => d.status === 'needs_response' || d.status === 'under_review');
  const table = card.getByRole('table', { name: 'Disputas' });
  if (open.length) await expect(table.getByRole('link', { name: open[0]!.description }).first()).toBeVisible();
  await expect(table.getByText('ganha')).toHaveCount(0);

  await card.getByRole('radio', { name: 'Todas' }).click();
  await expect(page).toHaveURL(/disputas=todas/);
  await expect(card.getByRole('table', { name: 'Disputas' }).getByText('ganha').first()).toBeVisible();
});

test('a decided dispute shows the response that was sent, read-only', async () => {
  const won = (await disputes()).items.find((d) => d.status === 'won')!;
  await page.locator('#disputas').getByRole('row').filter({ hasText: 'ganha' }).first().getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/financeiro/recebimentos/disputas/${won.id}`));
  const sheet = page.getByRole('dialog', { name: /Disputa de/ });
  await expect(sheet.getByText('Evidências')).toBeVisible();
  await expect(sheet.getByText(/termo de consentimento assinado/)).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Enviar resposta' })).toHaveCount(0);
  await expect(sheet.getByRole('link', { name: 'Abrir a cobrança' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Closing returns exactly where we were: the list with the "Todas" filter.
  await expect(page).toHaveURL(/\/financeiro\/recebimentos\?disputas=todas/);
});

test('answers an open dispute with the evidence; saving closes the sheet and confirms', async () => {
  // A charge of its own, paid by the patient and then disputed at the bank (the provider notifies us).
  const description = `Preenchimento labial · disputa ${unique()}`;
  const created = await page.request.post('/v1/org/payments/charges', {
    headers: await csrfHeaders(page, headers),
    data: { amountCents: 95_000, description, payer: { name: 'Paciente da disputa', email: `disputa.${unique()}@example.com` }, methods: ['card'] },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const charge = (await created.json()) as { id: string; checkoutUrl: string | null };
  const session = await simulatorSession(charge.checkoutUrl!);
  const paid = await fetch(`${SIMULATOR_URL}/sim/checkout/${session.id}/pay`, { method: 'POST', redirect: 'manual' });
  expect(paid.status).toBe(303);
  const paymentIntent = (await simulatorSession(charge.checkoutUrl!)).payment_intent!;
  expect(paymentIntent).toMatch(/^pi_sim_/);
  await disputeAtSimulator(paymentIntent);
  await expect.poll(async () => (await disputes()).items.find((d) => d.description === description)?.status, { timeout: 20_000 }).toBe('needs_response');
  const pending = (await disputes()).items.find((d) => d.description === description)!;

  await page.goto(`/financeiro/recebimentos/disputas/${pending.id}`);
  const sheet = page.getByRole('dialog', { name: /Disputa de/ });
  await expect(sheet.getByText(/Responder até/)).toBeVisible();
  const send = sheet.getByRole('button', { name: 'Enviar resposta' });
  await expect(send).toBeDisabled();
  await sheet.getByRole('textbox', { name: 'Evidências' }).fill('Procedimento realizado em 12/11 no consultório; termo de consentimento assinado e fotos do antes e depois.');
  await expect(send).toBeEnabled();
  // The evidence goes to the provider; it then reviews the dispute.
  await send.click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/financeiro\/recebimentos(#disputas)?$/);
  const after = (await disputes()).items.find((d) => d.id === pending.id)!;
  expect(after.status).toBe('under_review');
  await expect(page.locator('#disputas').getByRole('row').filter({ hasText: description }).getByText('em análise').first()).toBeVisible();
});

test('lists payouts and opens a failed one with its reason', async () => {
  const payouts = (await (await page.request.get('/v1/org/payments/payouts?limit=10', { headers })).json()) as Payouts;
  const failed = payouts.items.find((p) => p.status === 'failed')!;
  await page.goto('/financeiro/recebimentos');
  const card = page.locator('#repasses');
  await expect(card.getByRole('table', { name: 'Repasses' })).toBeVisible();
  await expect(card.getByText('pago').first()).toBeVisible();
  await card.getByRole('row').filter({ hasText: 'falhou' }).first().getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/financeiro/recebimentos/repasses/${failed.id}`));
  const sheet = page.getByRole('dialog', { name: /Repasse de/ });
  await expect(sheet.getByText('Motivo da falha')).toBeVisible();
  await expect(sheet.getByText('conta bancária encerrada')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/financeiro\/recebimentos(#repasses)?$/);
});
