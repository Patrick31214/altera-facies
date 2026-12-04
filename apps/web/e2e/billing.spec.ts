import type { Browser, BrowserContext, Page } from '@playwright/test';
import { DEV, acceptInvitationAsNewAccount, expect, signIn, test, unique } from './fixtures';

/**
 * Build 4 — /assinatura: the clinic's plan with its price in the country's currency, the plan sheet
 * (its own URL, over the page) and checkout.
 *
 * Clínica Aurora (seed) is subscribed: its owner sees the plan and the price, and the plan sheet in
 * "change plan" mode. A brand-new clinic, registered by the Founder through "Nova clínica" and
 * accepted by its owner (password + mandatory 2FA), has no plan: it chooses one and checkout
 * starts at the country's payment provider — on the end-to-end stack, the payments-provider
 * simulator of the test tooling (Build 6A; no real provider, no money): the owner pays there, the
 * provider's signed notification starts the subscription, and /assinatura shows the plan.
 * Prices are read from the API (`GET /v1/org/billing/plans`), never assumed, and every run creates
 * its own clinic, so the file runs repeatedly against the same database.
 */
test.describe.configure({ mode: 'serial' });

interface Offers {
  currency: string;
  saleEnabled: boolean;
  /** Subscription providers with credentials in this installation. */
  providers: string[];
  items: { planId: string; name: string; currency: string; priceMonthlyCents: number; priceAnnualCents: number; trialDays: number }[];
}
interface Status {
  saleEnabled: boolean;
  subscription: { planId: string; planName: string; unitPriceCents: number; currency: string; billingCycle: 'monthly' | 'annual'; status: string } | null;
}

const money = (cents: number, currency: string) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(cents / 100);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Money as the page shows it (Intl puts a no-break space after the symbol). */
const moneyRe = (cents: number, currency: string) => new RegExp(escape(money(cents, currency)).replace(/\u00a0/g, '\\s'));

async function orgHeaders(page: Page): Promise<Record<string, string>> {
  const session = (await (await page.request.get('/v1/auth/session')).json()) as { memberships: { organizationId: string }[] };
  return { 'x-org-id': session.memberships[0]!.organizationId };
}

async function billing(page: Page): Promise<{ status: Status; offers: Offers }> {
  const headers = await orgHeaders(page);
  const [s, o] = await Promise.all([page.request.get('/v1/org/billing/subscription', { headers }), page.request.get('/v1/org/billing/plans', { headers })]);
  expect(s.ok() && o.ok()).toBeTruthy();
  return { status: (await s.json()) as Status, offers: (await o.json()) as Offers };
}

let browser: Browser;
const contexts: BrowserContext[] = [];

/** A browser of its own for each person (a fresh session, no cookies shared). */
async function newPage(): Promise<Page> {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  contexts.push(context);
  return context.newPage();
}

test.beforeAll(({ browser: b }: { browser: Browser }) => {
  browser = b;
});

test.afterAll(async () => {
  await Promise.all(contexts.map((c) => c.close()));
});

test('a subscribed clinic sees its plan and price; the plan sheet opens over the page with its URL and closes back', async () => {
  const page = await newPage();
  await signIn(page, DEV.owner);
  const { status, offers } = await billing(page);
  const sub = status.subscription;
  expect(sub, 'Clínica Aurora is subscribed in the development seed').not.toBeNull();

  await page.goto('/assinatura');
  await expect(page.getByRole('heading', { name: 'Assinatura', level: 1 })).toBeVisible();
  await expect(page.getByText(`Plano ${sub!.planName} · faturas, recibos e forma de pagamento`)).toBeVisible();
  const plan = page.locator('.billing-plan');
  await expect(plan.getByText(sub!.planName, { exact: true })).toBeVisible();
  await expect(plan).toContainText(moneyRe(sub!.unitPriceCents, sub!.currency));
  await expect(plan).toContainText(sub!.billingCycle === 'annual' ? '/ano' : '/mês');
  await expect(page.getByText(/^Em caso de atraso: \d+ dias de carência; cancelamento após \d+ dias de suspensão\.$/)).toBeVisible();

  await page.getByRole('link', { name: 'Trocar de plano' }).click();
  await expect(page).toHaveURL(/\/assinatura\/planos$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Trocar de plano' }) });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText(`Preços em ${offers.currency}, do seu país.`, { exact: false })).toBeVisible();
  const plans = sheet.getByRole('radiogroup', { name: 'Planos' });
  for (const o of offers.items) {
    const radio = plans.getByRole('radio', { name: new RegExp(`^${escape(o.name)}`) });
    await expect(radio).toContainText(moneyRe(o.priceMonthlyCents, o.currency));
    await expect(radio).toContainText('/mês');
  }
  const current = plans.getByRole('radio', { name: new RegExp(`^${escape(sub!.planName)}`) });
  await expect(current).toHaveAttribute('aria-checked', 'true');
  await expect(current.getByText('plano atual')).toBeVisible();
  await expect(sheet.getByText('A troca vale a partir do próximo ciclo; não há cobrança proporcional.')).toBeVisible();

  // The other cycle shows the annual prices; the current plan and cycle cannot be "changed" to itself.
  await sheet.getByRole('radio', { name: 'Anual' }).click();
  for (const o of offers.items) {
    await expect(plans.getByRole('radio', { name: new RegExp(`^${escape(o.name)}`) })).toContainText(moneyRe(o.priceAnnualCents, o.currency));
  }
  await sheet.getByRole('radio', { name: sub!.billingCycle === 'annual' ? 'Anual' : 'Mensal' }).click();
  await expect(sheet.getByRole('button', { name: 'Confirmar troca' })).toBeDisabled();

  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/assinatura$/);
  await expect(plan.getByText(sub!.planName, { exact: true })).toBeVisible();
});

test('a new clinic without a plan chooses one and subscribes through the provider’s checkout', async () => {
  // The Founder registers the clinic and gets the owner's invitation link.
  const founder = await newPage();
  await signIn(founder, DEV.founder);
  const id = unique();
  const clinic = `Clínica Checkout ${id}`;
  const email = `dona.${id}@checkout.test`;
  await founder.goto('/founder/clinicas');
  await founder.getByRole('link', { name: 'Nova clínica' }).click();
  await expect(founder).toHaveURL(/\/founder\/clinicas\/nova$/);
  const form = founder.getByRole('dialog').filter({ has: founder.getByRole('heading', { name: 'Nova clínica' }) });
  await form.getByLabel(/^Nome da clínica/).fill(clinic);
  await form.getByLabel(/^Unidade 1/).fill(`${clinic} Centro`);
  await form.getByLabel(/^Nome do proprietário/).fill('Dra. Teste Checkout');
  await form.getByLabel(/^E-mail do proprietário/).fill(email);
  await form.getByRole('button', { name: 'Cadastrar clínica' }).click();
  const created = founder.getByRole('dialog').filter({ has: founder.getByRole('heading', { name: `${clinic} cadastrada` }) });
  const link = await created.getByRole('textbox', { name: /^Link de convite do proprietário/ }).inputValue();
  expect(link).toMatch(/\/convite\/[\w-]+$/);

  // The owner accepts (password + mandatory 2FA) in a browser of their own.
  const page = await newPage();
  await acceptInvitationAsNewAccount(page, link, email);
  const { status, offers } = await billing(page);
  expect(status.subscription).toBeNull();

  await page.goto('/assinatura');
  await expect(page.getByRole('heading', { name: 'Assinatura', level: 1 })).toBeVisible();
  await expect(page.getByText('Escolha um plano para usar a plataforma')).toBeVisible();
  await expect(page.getByText('Nenhum plano ativo')).toBeVisible();
  if (!offers.saleEnabled) {
    // Not on sale in this country: said plainly, and there is nothing to choose.
    await expect(page.getByText('A plataforma ainda não está à venda no país da sua clínica.', { exact: false })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Escolher plano' })).toHaveCount(0);
    return;
  }

  await page.getByRole('link', { name: 'Escolher plano' }).click();
  await expect(page).toHaveURL(/\/assinatura\/planos$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Escolher plano' }) });
  await expect(sheet.getByText(`Preços em ${offers.currency}, do seu país.`, { exact: false })).toBeVisible();
  const plans = sheet.getByRole('radiogroup', { name: 'Planos' });
  for (const o of offers.items) {
    await expect(plans.getByRole('radio', { name: new RegExp(`^${escape(o.name)}`) })).toContainText(moneyRe(o.priceMonthlyCents, o.currency));
  }

  // The cheapest plan: the preview states the trial and the first charge before anything is paid.
  const offer = [...offers.items].sort((a, b) => a.priceMonthlyCents - b.priceMonthlyCents)[0]!;
  await plans.getByRole('radio', { name: new RegExp(`^${escape(offer.name)}`) }).click();
  const preview = sheet.locator('.billing-preview');
  await expect(preview.getByText('Primeira cobrança', { exact: true })).toBeVisible();
  await expect(preview).toContainText(moneyRe(offer.priceMonthlyCents, offer.currency));
  if (offer.trialDays > 0) await expect(preview.getByText(`${offer.trialDays} dias de teste grátis`)).toBeVisible();

  // The stack's subscription provider is the simulator (Stripe's API): checkout opens on its page.
  expect(offers.providers).toEqual(['stripe']);
  await sheet.getByRole('button', { name: 'Assinar' }).click();
  await expect(page.getByRole('heading', { name: 'Pagamento simulado' })).toBeVisible();

  // Cancelling at the provider returns to the honest page: nothing is active yet.
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page).toHaveURL(/assinatura%3Fcheckout%3Dcancelado|\/assinatura\?checkout=cancelado/);
  // The session cookie is SameSite=Strict, so the provider's cross-site redirect arrives without it (reported in
  // Build 6A's final report); reopening the app (a same-site navigation) is signed in again.
  await page.goto('/assinatura');
  await expect(page.getByRole('heading', { name: 'Assinatura', level: 1 })).toBeVisible();
  const pending = (await billing(page)).status.subscription;
  expect(pending?.status).toBe('incomplete');

  // Paying there: the provider notifies the platform and the plan starts (with its trial, if any).
  await page.goto('/assinatura');
  await expect(page.getByText('Assinatura aguardando pagamento')).toBeVisible();
  await page.getByRole('link', { name: 'Continuar o pagamento' }).click();
  await expect(page.getByRole('heading', { name: 'Pagamento simulado' })).toBeVisible();
  await page.getByRole('button', { name: 'Pagar (simulação)' }).click();
  await expect(page).toHaveURL(/assinatura%3Fcheckout%3Dconcluido|\/assinatura\?checkout=concluido/);
  await page.goto('/assinatura');
  await expect.poll(async () => (await billing(page)).status.subscription?.status).toBe(offer.trialDays > 0 ? 'trialing' : 'active');
  await page.reload();
  await expect(page.locator('.billing-plan').getByText(offer.name, { exact: true })).toBeVisible();
  await expect(page.getByText('Nenhum plano ativo')).toHaveCount(0);
});
