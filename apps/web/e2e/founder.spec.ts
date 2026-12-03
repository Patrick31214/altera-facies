import type { Browser, Page } from '@playwright/test';
import { DEV, expect, freshTotp, signIn, test, unique } from './fixtures';

/**
 * Founder console (screens 15 and 19): plans, promo codes and links, soft delete and restore,
 * the overview's real numbers and the spending kill switch. Every test creates its own data, so
 * the file can run repeatedly against the same database.
 */
test.describe.configure({ mode: 'serial' });

let page: Page;

/** A field by its visible label (required fields add a hidden "(obrigatório)" to the name). */
const field = (scope: Pick<Page, 'getByLabel'>, label: string) =>
  scope.getByLabel(new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\(obrigatório\\))?$`));

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost:3000' }).catch(() => undefined);
  page = await context.newPage();
  await signIn(page, DEV.founder);
});

test.afterAll(async () => {
  await page.context().close();
});

/** Creates a plan through the "Novo plano" overlay and returns its id (from the URL it opens on). */
async function createPlan(name: string, opts: { modules?: string[]; limits?: Record<string, string> } = {}): Promise<string> {
  await page.goto('/founder/planos');
  await page.getByRole('link', { name: 'Novo plano' }).first().click();
  await expect(page).toHaveURL(/\/founder\/planos\/novo$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Novo plano' }) });
  await field(sheet, 'Nome').fill(name);
  await field(sheet, 'Mensal').fill('19900');
  await field(sheet, 'Anual').fill('199000');
  for (const m of opts.modules ?? []) await sheet.getByRole('switch', { name: m, exact: true }).click();
  for (const [label, value] of Object.entries(opts.limits ?? {})) await field(sheet, label).fill(value);
  await sheet.getByRole('button', { name: 'Criar plano' }).click();
  await expect(page).toHaveURL(/\/founder\/planos\?plano=[0-9a-f-]{36}$/);
  return new URL(page.url()).searchParams.get('plano') ?? '';
}

test('a plan created in the "Novo plano" overlay appears in the list and opens in the editor', async () => {
  const name = `E2E Plano ${unique()}`;
  await createPlan(name, { modules: ['Face AI', 'Copilot'], limits: { Profissionais: '4', 'Créditos de IA': '1500' } });

  const card = page.locator(`[data-plan-card="${name}"]`);
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('aria-current', 'page');
  await expect(card).toContainText('R$ 199,00');

  const editor = page.getByRole('region', { name: `Plano ${name}` });
  await expect(editor.getByRole('heading', { level: 2 })).toContainText(name);
  await expect(editor.getByRole('switch', { name: 'Face AI', exact: true })).toBeChecked();
  await expect(editor.getByRole('switch', { name: 'Copilot', exact: true })).toBeChecked();
  await expect(editor.getByRole('switch', { name: 'API', exact: true })).not.toBeChecked();
  await expect(field(editor, 'Profissionais')).toHaveValue('4');
  await expect(field(editor, 'Créditos de IA')).toHaveValue('1.500');
  await expect(field(editor, 'Pacientes ativos')).toHaveValue('0');

  // Saving in place keeps the page and confirms it.
  await field(editor, 'Profissionais').fill('6');
  await editor.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole('region', { name: `Plano ${name}` }).getByLabel('Profissionais', { exact: true })).toHaveValue('6');
});

test('a promo code (percent, 3 cycles, max uses, eligible plan) appears in the codes table and gets a promo link', async () => {
  const code = `E2E${unique().toUpperCase()}`.slice(0, 20);
  await page.goto('/founder/promocoes');
  await page.getByRole('link', { name: 'Novo código' }).click();
  await expect(page).toHaveURL(/\/founder\/promocoes\/codigos\/novo$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Novo código' }) });
  await field(sheet, 'Código').fill(code);
  await field(sheet, 'Percentual de desconto').fill('25');
  await field(sheet, 'Ciclos de cobrança').fill('3');
  await field(sheet, 'Máximo de usos').fill('100');
  await sheet.getByRole('checkbox', { name: 'Pro 3D', exact: true }).check();
  await sheet.getByRole('button', { name: 'Criar código' }).click();

  await expect(page).toHaveURL(/\/founder\/promocoes$/);
  const row = page.getByRole('row', { name: new RegExp(code) });
  await expect(row).toBeVisible();
  await expect(row).toContainText('25% por 3 ciclos');
  await expect(row).toContainText('0/100');
  await expect(row).toContainText('Pro 3D');

  // The plans page creates (or copies) the code's link with the "link" button.
  await page.goto('/founder/planos');
  await page.getByRole('button', { name: `Link do código ${code}` }).click();
  const linkField = field(page, `Link de ${code}`);
  await expect(linkField).toHaveValue(new RegExp(`/p/${code.toLowerCase()}`));
});

test('deleting a plan moves it to the trash (with a reason) and restoring brings it back', async () => {
  const name = `E2E Lixeira ${unique()}`;
  const id = await createPlan(name);

  const editor = page.getByRole('region', { name: `Plano ${name}` });
  await editor.getByRole('button', { name: 'Excluir', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByRole('button', { name: 'Excluir' })).toBeDisabled();
  await field(confirm, 'Motivo').fill('Plano de teste automatizado');
  await confirm.getByRole('button', { name: 'Excluir' }).click();
  await expect(page.getByText('Plano movido para a lixeira', { exact: true })).toBeVisible();
  await expect(page.locator(`[data-plan-card="${name}"]`)).toHaveCount(0);

  await page.getByRole('tab', { name: /Lixeira/ }).click();
  await expect(page).toHaveURL(/vista=lixeira/);
  const trashed = page.locator(`[data-plan-card="${name}"]`);
  await expect(trashed).toBeVisible();
  await trashed.click();
  await expect(page).toHaveURL(new RegExp(`plano=${id}`));
  await page.getByRole('region', { name: `Plano ${name}` }).getByRole('button', { name: 'Restaurar' }).click();

  await expect(page).toHaveURL(new RegExp(`/founder/planos\\?plano=${id}$`));
  await expect(page.getByRole('tab', { name: /Atuais/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(`[data-plan-card="${name}"]`)).toBeVisible();
});

test('the overview shows real numbers and the kill switch pauses and resumes spending', async () => {
  await page.goto('/founder');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Visão geral');
  const mrr = page.getByRole('group', { name: 'Receita mensal' });
  await expect(mrr).toBeVisible();
  await expect(mrr).toContainText('R$');
  await expect(mrr).not.toContainText(/R\$\s0,00/);
  await expect(page.getByRole('group', { name: 'Clínicas ativas' })).not.toContainText(/^Clínicas ativas0/);

  const spend = page.getByRole('region', { name: 'Gastos de IA e mensagens' });
  await expect(spend.getByText('Nada que gasta dinheiro começa sozinho.')).toBeVisible();

  const confirmWithReason = async (button: string, reason: string) => {
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ has: page.getByLabel('Motivo') });
    await expect(dialog.getByRole('button', { name: button })).toBeDisabled();
    await field(dialog, 'Motivo').fill(reason);
    await dialog.getByRole('button', { name: button }).click();
    // Sensitive action: re-authentication may be asked if the step-up window has closed.
    const stepUp = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Confirme que é você' }) });
    const done = page.getByText(button === 'Pausar' ? 'Gastos pausados' : 'Gastos retomados').first();
    await expect(stepUp.or(done)).toBeVisible();
    if (await stepUp.isVisible()) {
      await stepUp.getByLabel('Código de 6 dígitos').fill(await freshTotp(DEV.totpSecret, DEV.founder));
      await stepUp.getByRole('button', { name: 'Confirmar' }).click();
    }
  };

  await spend.getByRole('button', { name: 'Pausar' }).click();
  await confirmWithReason('Pausar', 'Teste automatizado do interruptor');
  await expect(spend.getByRole('status')).toContainText('Teste automatizado do interruptor');
  await spend.getByRole('button', { name: 'Retomar' }).click();
  await confirmWithReason('Retomar', 'Fim do teste automatizado');
  await expect(spend.getByRole('button', { name: 'Pausar' })).toBeVisible();
  await expect(spend.getByRole('status')).toHaveCount(0);
});
