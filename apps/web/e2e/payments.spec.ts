import type { Browser, Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';
import { newClinicOwner, simulatorSession } from './simulator';

/**
 * Build 4 — the clinic's receiving account (patients pay the clinic directly), its charges and the
 * patient's public payment page, against the real API.
 *
 * Build 6A · the end-to-end stack is deterministic: Stripe is the only provider with credentials,
 * and they point at the payments-provider simulator of the test tooling (no real provider, no
 * money). Clínica Aurora's receiving account is connected there (scripts/seed-payments-simulator.ts),
 * so a charge is created, paid on the provider's checkout page and confirmed by the provider's
 * signed notification. Pagar.me, Asaas and Mercado Pago have no credentials here: they can be seen
 * but not connected, and the server says so in words. A brand-new clinic, with no receiving
 * account, is told to connect one before charging.
 */
test.describe.configure({ mode: 'serial' });

interface Accounts {
  accounts: { provider: string; status: string; chargesEnabled: boolean }[];
  available: { provider: string; name: string; configured: boolean }[];
}

let page: Page;
let accounts: Accounts;

/** Every field of a sheet, whatever its required/optional suffix. */
const field = (scope: Pick<Page, 'getByLabel'>, label: string) =>
  scope.getByLabel(new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( ?opcional)?( \\((obrigatório|opcional)\\))?$`));

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  await signIn(page, DEV.owner);
  const session = (await (await page.request.get('/v1/auth/session')).json()) as { memberships: { organizationId: string; organizationName: string }[] };
  const orgId = session.memberships.find((m) => m.organizationName === 'Clínica Aurora')!.organizationId;
  const res = await page.request.get('/v1/org/payments/accounts', { headers: { 'x-org-id': orgId } });
  expect(res.ok()).toBeTruthy();
  accounts = (await res.json()) as Accounts;
});

test.afterAll(async () => {
  await page.context().close();
});

const receiving = () => accounts.accounts.some((a) => a.status === 'active' && a.chargesEnabled);

test('the receiving page shows every provider of the country and connects only those this installation has credentials for', async () => {
  await page.goto('/financeiro/recebimentos');
  await expect(page.getByRole('heading', { name: 'Recebimentos', level: 1 })).toBeVisible();
  await expect(page.getByText('Sua conta de recebimento: os pacientes pagam a clínica diretamente')).toBeVisible();
  expect(accounts.available.length).toBeGreaterThan(0);
  // The stack's providers: Stripe (the simulator) only; Aurora receives through it.
  expect(accounts.available.filter((p) => p.configured).map((p) => p.provider)).toEqual(['stripe']);
  expect(receiving(), 'Clínica Aurora receives through the payments simulator (seed-payments-simulator.ts)').toBe(true);

  const connected = new Set(accounts.accounts.filter((a) => a.status !== 'disconnected').map((a) => a.provider));
  const group = page.getByLabel('Conectar com');
  for (const p of accounts.available.filter((x) => !connected.has(x.provider))) {
    const button = group.getByRole('button', { name: `Conectar ${p.name}` });
    await expect(button).toBeVisible();
    if (p.configured) await expect(button).toBeEnabled();
    else await expect(button).toBeDisabled();
  }

  const charges = page.locator('#cobrancas');
  await expect(charges.getByText('Cobranças de pacientes').first()).toBeVisible();
  await expect(charges.getByRole('link', { name: 'Nova cobrança' })).toBeVisible();
  await expect(page.getByText('Conecte uma conta de recebimento', { exact: true })).toHaveCount(0);
});

test('the Pagar.me connection opens in a sheet with its own URL, is validated by the server and closes back', async () => {
  // Pagar.me is offered in Brazil; this stack has no Pagar.me credentials and Aurora has no account there.
  const pagarme = accounts.available.find((p) => p.provider === 'pagarme');
  expect(pagarme, 'Pagar.me is offered to Brazilian clinics').toBeTruthy();
  expect(pagarme!.configured).toBe(false);
  expect(accounts.accounts.some((a) => a.provider === 'pagarme' && a.status !== 'disconnected')).toBe(false);

  // The button is disabled without credentials; the sheet's own URL still opens it.
  await page.goto('/financeiro/recebimentos');
  await expect(page.getByLabel('Conectar com').getByRole('button', { name: 'Conectar Pagar.me' })).toBeDisabled();
  await page.goto('/financeiro/recebimentos/conectar/pagarme');
  await expect(page).toHaveURL(/\/financeiro\/recebimentos\/conectar\/pagarme$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Conectar Pagar.me' }) });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText(/conta bancária da clínica e do representante legal/)).toBeVisible();

  // Nothing filled: the server refuses and the sheet says so (nothing is created).
  await sheet.getByRole('button', { name: 'Continuar' }).click();
  // The summary alert, above the per-field errors (each field announces its own).
  await expect(sheet.getByRole('alert').filter({ hasText: 'Alguns campos precisam de correção.' })).toBeVisible();

  {
    // A complete form, but no Pagar.me credentials here: the clinic is told plainly, nothing is created.
    await field(sheet, 'E-mail').first().fill(`financeiro.${unique()}@aurora.local`);
    await field(sheet, 'Titular').fill('Clínica Aurora Estética Ltda');
    await field(sheet, 'CNPJ do titular').fill('11.222.333/0001-81');
    await field(sheet, 'Banco (código)').fill('341');
    await field(sheet, 'Agência').fill('1234');
    await field(sheet, 'Conta').fill('123456');
    await field(sheet, 'Dígito').fill('7');
    await field(sheet, 'Nome').fill('Dra. Marina Alves');
    await field(sheet, 'CPF').fill('52998224725');
    await field(sheet, 'E-mail').nth(1).fill('marina@aurora.local');
    await field(sheet, 'Data de nascimento').fill('10/04/1985');
    await field(sheet, 'Profissão').fill('Cirurgiã-dentista');
    await field(sheet, 'Telefone').fill('+55 11 98888-7777');
    await field(sheet, 'Renda mensal').fill('2000000');
    await field(sheet, 'Faturamento anual da clínica').fill('120000000');
    await sheet.getByRole('button', { name: 'Continuar' }).click();
    await expect(sheet.getByRole('alert')).toContainText('O provedor de pagamentos ainda não está conectado.');
  }

  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/financeiro\/recebimentos$/);
  await expect(page.getByRole('heading', { name: 'Recebimentos', level: 1 })).toBeVisible();
});

test('the new-charge sheet validates the charge, creates it with its link, and the payer pays at the provider', async () => {
  const description = `Toxina botulínica — retorno ${unique()}`;
  await page.goto('/financeiro/recebimentos/cobrancas/nova');
  await expect(page).toHaveURL(/\/financeiro\/recebimentos\/cobrancas\/nova$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Nova cobrança' }) });
  await expect(sheet).toBeVisible();
  const create = sheet.getByRole('button', { name: 'Criar cobrança' });

  // Amount, description and payer are required before the charge can be sent.
  await expect(create).toBeDisabled();
  await field(sheet, 'Valor').fill('15000');
  await expect(field(sheet, 'Valor')).toHaveValue(/150,00/);
  await expect(create).toBeDisabled();
  await field(sheet, 'Descrição').fill(description);
  await expect(create).toBeDisabled();
  await field(sheet, 'Nome do pagador').fill('P');
  await expect(create).toBeDisabled();
  await field(sheet, 'Nome do pagador').fill('Helena Prado');
  await expect(create).toBeEnabled();

  // Created at the provider: the sheet closes, confirms, and the charge is listed, waiting.
  await create.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Cobrança criada. Copie o link e envie ao paciente.').first()).toBeVisible();
  await expect(page).toHaveURL(/\/financeiro\/recebimentos(#cobrancas)?$/);
  const row = page.getByRole('row').filter({ hasText: description });
  await expect(row).toBeVisible();
  await expect(row.getByText('aguardando')).toBeVisible();

  const orgId = (await (await page.request.get('/v1/auth/session')).json() as { memberships: { organizationId: string; organizationName: string }[] }).memberships.find((m) => m.organizationName === 'Clínica Aurora')!.organizationId;
  const list = (await (await page.request.get('/v1/org/payments/charges?limit=50', { headers: { 'x-org-id': orgId } })).json()) as { items: { id: string; description: string; paymentUrl: string; checkoutUrl: string | null; status: string }[] };
  const charge = list.items.find((c) => c.description === description)!;
  expect(charge.paymentUrl).toMatch(/\/pagar\/[\w-]+$/);
  expect(charge.checkoutUrl).toBeTruthy();

  // The payer opens the link on a phone, without any session, and pays on the provider's page.
  const phone = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'pt-BR' });
  const payer = await phone.newPage();
  await payer.goto(new URL(charge.paymentUrl).pathname);
  await expect(payer.getByRole('heading', { name: description })).toBeVisible();
  await expect(payer.getByText('R$ 150,00')).toBeVisible();
  await payer.getByRole('link', { name: 'Pagar com segurança' }).click();
  await expect(payer.getByRole('heading', { name: 'Pagamento simulado' })).toBeVisible();
  await payer.getByRole('button', { name: 'Pagar (simulação)' }).click();
  // Back on the payment page: the provider's signed notification confirmed it.
  await expect(payer.getByText(/Pagamento confirmado em/)).toBeVisible();
  expect((await simulatorSession(charge.checkoutUrl!)).payment_status).toBe('paid');
  await phone.close();

  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: description }).getByText('paga')).toBeVisible();
});

test('a new clinic without a receiving account is told to connect one before charging', async ({ browser }: { browser: Browser }) => {
  const owner = await newClinicOwner(browser, 'Recebimentos');
  const p = owner.page;
  await p.goto('/financeiro/recebimentos');
  await expect(p.getByText('Conecte uma conta de recebimento', { exact: true })).toBeVisible();
  await expect(p.getByText(/Para cobrar pacientes \(Pix, boleto e cartão em parcelas\), conecte a conta da clínica/)).toBeVisible();
  await expect(p.getByText('Nenhuma conta conectada ainda.')).toBeVisible();
  await expect(p.locator('#cobrancas').getByRole('link', { name: 'Nova cobrança' })).toHaveCount(0);

  // Its own URL still opens the sheet; the server refuses and the sheet keeps what was typed.
  await p.goto('/financeiro/recebimentos/cobrancas/nova');
  const sheet = p.getByRole('dialog').filter({ has: p.getByRole('heading', { name: 'Nova cobrança' }) });
  await field(sheet, 'Valor').fill('15000');
  await field(sheet, 'Descrição').fill('Toxina botulínica — retorno');
  await field(sheet, 'Nome do pagador').fill('Helena Prado');
  await sheet.getByRole('button', { name: 'Criar cobrança' }).click();
  await expect(sheet.getByRole('alert')).toContainText('Conecte uma conta de recebimento para cobrar pacientes.');
  await expect(field(sheet, 'Descrição')).toHaveValue('Toxina botulínica — retorno');
  await sheet.getByRole('button', { name: 'Cancelar' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(p.getByRole('row').filter({ hasText: 'Toxina botulínica — retorno' })).toHaveCount(0);
  await owner.close();
});

test('a payment link that does not exist shows a clear page, never an error', async () => {
  for (const token of [`${unique()}${'x'.repeat(24)}`.slice(0, 32), 'abc', 'not a token!']) {
    const response = await page.goto(`/pagar/${encodeURIComponent(token)}`);
    expect(response?.status()).toBe(404);
    await expect(page.getByText('Página não encontrada')).toBeVisible();
    await expect(page.getByText('O endereço pode ter mudado ou você não tem acesso a ele.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ir para o início' })).toBeVisible();
  }
  // The API behind it answers the same for an unknown token (no detail leaks).
  const api = await page.request.get(`/v1/public/pay/${'z'.repeat(32)}`);
  expect(api.status()).toBe(404);
  expect(((await api.json()) as { error: { code: string } }).error.code).toBe('not_found');
});
