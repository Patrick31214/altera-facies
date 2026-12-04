import type { Page } from '@playwright/test';
import { DEV, expect, freshTotp, signIn, test, unique } from './fixtures';

/**
 * Finance AI and Smart Pricing, end to end: the finance overview with its period in the URL and
 * the streamed CSV export; an expense created, archived (kept) and restored in sheets with their
 * own URLs; the settings saved in place; an hourly cost added; and Smart Pricing — the engine
 * proposes, a person confirms a price (with step-up) and the procedure's price changes. The AI
 * explanation is never requested here (it spends money: law 15).
 */
test.describe.configure({ mode: 'serial' });

async function useCentro(page: Page, unit = 'Aurora Centro') {
  const session = (await (await page.request.get('/v1/auth/session')).json()) as {
    memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[];
  };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  // Organization-wide roles (finance) belong to no unit: the unit comes from the organization's list.
  let clinicId = m.clinics.find((c) => c.name === unit)?.id;
  if (!clinicId) {
    const list = (await (await page.request.get('/v1/org/clinics', { headers: { 'x-org-id': m.organizationId } })).json()) as { items: { id: string; name: string }[] };
    clinicId = list.items.find((c) => c.name === unit)!.id;
  }
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000');
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: url.hostname, path: '/' },
  ]);
  const cookies = await page.context().cookies();
  const csrf = decodeURIComponent(cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '');
  return { orgId: m.organizationId, clinicId, headers: { 'X-Org-Id': m.organizationId, 'X-Clinic-Id': clinicId, 'x-csrf-token': csrf, 'content-type': 'application/json' } };
}

const expenseName = `Aluguel e2e ${unique()}`;
const procedureName = `Bioestimulador e2e ${unique()}`;

test('overview: period in the URL, sections by permission and the CSV export', async ({ page }) => {
  await signIn(page, DEV.finance);
  const { orgId, clinicId } = await useCentro(page);
  await page.goto('/financeiro');
  await expect(page.getByRole('heading', { name: 'Financeiro', level: 1 })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Seções do financeiro' });
  for (const s of ['Visão geral', 'Receitas', 'Custos e margens', 'Fluxo de caixa', 'Recebíveis', 'Despesas', 'Preços', 'Configurações']) {
    await expect(nav.getByRole('link', { name: s })).toBeVisible();
  }
  await expect(nav.getByRole('link', { name: 'Visão geral' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Finance AI', { exact: true })).toBeVisible();
  // The navigation shows only the modules the role can read: finance reads no patient records.
  const mainNav = page.getByRole('navigation', { name: 'Navegação principal' });
  await expect(mainNav.getByRole('link', { name: 'Financeiro' })).toBeVisible();
  await expect(mainNav.getByRole('link', { name: 'Pacientes' })).toHaveCount(0);

  // The period lives in the URL and is carried from one section to another.
  await page.getByRole('combobox', { name: 'Período' }).click();
  await page.getByRole('option', { name: 'Últimos 30 dias' }).click();
  await expect(page).toHaveURL(/periodo=30d/);
  await nav.getByRole('link', { name: 'Receitas' }).click();
  await expect(page).toHaveURL(/\/financeiro\/receitas\?periodo=30d/);
  await expect(nav.getByRole('link', { name: 'Receitas' })).toHaveAttribute('aria-current', 'page');

  // The export is a plain link with the tenant in the query; it exports what is on screen: the
  // selected unit, or every unit once the organization-wide role switches to all units.
  const link = page.getByRole('link', { name: 'Exportar CSV' });
  const unitHref = (await link.getAttribute('href'))!;
  expect(unitHref).toContain('/v1/finance/export.csv?kind=revenue');
  expect(unitHref).toContain(`org=${orgId}`);
  expect(unitHref).toContain(`clinic=${clinicId}`);
  expect(unitHref).not.toContain('allUnits=');
  await page.getByRole('radiogroup', { name: 'Unidades' }).getByRole('radio', { name: 'Todas as unidades' }).click();
  await expect(page).toHaveURL(/unidades=todas/);
  await expect(link).toHaveAttribute('href', /allUnits=true/);
  const href = (await link.getAttribute('href'))!;
  const csv = await page.request.get(href);
  expect(csv.status()).toBe(200);
  expect(csv.headers()['content-type']).toContain('text/csv');
  expect(csv.headers()['content-disposition']).toContain('attachment');
  const text = await csv.text();
  expect(text.charCodeAt(0)).toBe(0xfeff);
  expect(text.split('\n')[0]).toContain(';');
});

test('a reception account sees receivables only, and the server refuses the rest', async ({ page }) => {
  await signIn(page, DEV.reception);
  // Reception works in Jardins (dev seed).
  const { headers } = await useCentro(page, 'Aurora Jardins');
  await page.goto('/financeiro/recebiveis');
  const nav = page.getByRole('navigation', { name: 'Seções do financeiro' });
  await expect(nav.getByRole('link', { name: 'Recebíveis' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Receitas' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Exportar CSV' })).toHaveCount(0);
  const r = await page.request.get('/v1/finance/revenue', { headers });
  expect(r.status()).toBe(403);
});

test('expense: created in a sheet with its own URL, archived with a reason and restored', async ({ page }) => {
  await signIn(page, DEV.finance);
  await useCentro(page);
  await page.goto('/financeiro/despesas');
  await page.getByRole('link', { name: 'Nova despesa' }).click();
  await expect(page).toHaveURL(/\/financeiro\/despesas\/nova/);
  const sheet = page.getByRole('dialog', { name: 'Nova despesa' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('combobox', { name: 'Categoria' }).click();
  await page.getByRole('option', { name: 'Aluguel' }).click();
  await sheet.getByLabel('Descrição').fill(expenseName);
  await sheet.getByLabel('Valor').fill('4.500,00');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page).toHaveURL(/\/financeiro\/despesas(\?|$)/);

  // Open it again (its own URL), archive it: it leaves the list but is kept.
  await page.getByRole('link', { name: new RegExp(expenseName) }).click();
  await expect(page).toHaveURL(/\/financeiro\/despesas\/[0-9a-f-]{36}/);
  const detail = page.getByRole('dialog', { name: 'Despesa' });
  await detail.getByRole('button', { name: 'Arquivar' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Arquivar esta despesa?' });
  await confirm.getByRole('textbox').fill('Lançada em duplicidade');
  await confirm.getByRole('button', { name: 'Arquivar' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(expenseName) })).toHaveCount(0);

  // The archived filter (in the URL) shows it; restoring brings it back.
  await page.getByRole('radio', { name: 'Arquivada' }).click();
  await expect(page).toHaveURL(/situacao=arquivadas/);
  await page.getByRole('link', { name: new RegExp(expenseName) }).click();
  await page.getByRole('dialog', { name: 'Despesa' }).getByRole('button', { name: 'Restaurar despesa' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
});

test('settings save in place and an hourly cost is added from its sheet', async ({ page }) => {
  await signIn(page, DEV.finance);
  await useCentro(page);
  await page.goto('/financeiro/configuracoes');
  const margin = page.getByLabel('Margem-alvo', { exact: true });
  await margin.fill('45');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page).toHaveURL(/\/financeiro\/configuracoes/);
  await expect(margin).toHaveValue(/45/);

  await page.getByRole('link', { name: 'Novo custo por hora' }).click();
  await expect(page).toHaveURL(/\/financeiro\/configuracoes\/custos-hora\/novo/);
  const sheet = page.getByRole('dialog', { name: 'Novo custo por hora' });
  await sheet.getByRole('radio', { name: /Sala/ }).click();
  // One rate per item and start date: a future date of its own keeps the test repeatable.
  const from = new Date(Date.now() + (30 + Math.floor(Math.random() * 3000)) * 86_400_000);
  const typed = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(from);
  await sheet.getByRole('textbox', { name: /^Vale a partir de/ }).fill(typed);
  await sheet.getByLabel('Custo por hora').fill('40,00');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  // Opened over the settings page, it closes back to exactly that page (opened directly, it
  // closes to the hourly costs section).
  await expect(page).toHaveURL(/\/financeiro\/configuracoes$/);
  await expect(page.getByRole('link', { name: /Padrão das salas da unidade/ }).first()).toBeVisible();
});

test('Smart Pricing: the engine proposes, a person confirms a price with step-up', async ({ page }) => {
  await signIn(page, DEV.owner);
  const { headers } = await useCentro(page);
  const created = await page.request.post('/v1/procedures', {
    headers,
    data: { name: procedureName, category: 'biostimulator', durationMinutes: 60, price: null },
  });
  expect(created.ok()).toBe(true);

  await page.goto('/financeiro/precos');
  await expect(page.getByText(/A sugestão parte do custo real por sessão/).filter({ visible: true })).toBeVisible();
  await page.getByRole('button', { name: 'Calcular sugestões' }).click();
  await expect(page.getByText(/sugestões calculadas/).first()).toBeVisible();
  const row = page.getByRole('row', { name: new RegExp(procedureName) });
  await expect(row.getByText('Aguardando decisão')).toBeVisible();
  await row.getByRole('link', { name: new RegExp(procedureName) }).click();
  await expect(page).toHaveURL(/\/financeiro\/precos\/[0-9a-f-]{36}/);

  const sheet = page.getByRole('dialog', { name: 'Sugestão de preço' });
  await expect(sheet.getByText('O procedimento ainda não tem preço.')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Explicar com IA' })).toBeVisible();
  await sheet.getByRole('radio', { name: /Outro valor/ }).click();
  await sheet.getByLabel('Novo preço').fill('1.200,00');
  await sheet.getByRole('button', { name: /^Confirmar R\$/ }).click();

  // Changing a price is sensitive: the person confirms it is them, unless they authenticated a
  // moment ago (the sign-in above is recent enough to count as the step-up).
  const stepUp = page.getByRole('dialog', { name: 'Confirme que é você' });
  const updated = page.getByText(/Preço atualizado para R\$/).first();
  const asked = await Promise.race([stepUp.waitFor().then(() => true), updated.waitFor().then(() => false)]);
  if (asked) {
    await stepUp.getByLabel('Código de 6 dígitos').fill(await freshTotp(DEV.totpSecret, DEV.owner));
    await stepUp.getByRole('button', { name: 'Confirmar' }).click();
  }

  await expect(updated).toBeVisible();
  await expect(page).toHaveURL(/\/financeiro\/precos(\?|$)/);
  await expect(page.getByRole('row', { name: new RegExp(procedureName) }).getByText('Confirmada')).toBeVisible();
  const list = (await (await page.request.get('/v1/finance/pricing', { headers })).json()) as {
    items: { procedure: { name: string; price: { amountCents: number } | null } }[];
  };
  expect(list.items.find((i) => i.procedure.name === procedureName)?.procedure.price?.amountCents).toBe(120000);
});

test('the patient record shows the real finance tab', async ({ page }) => {
  // The finance role reads no patient records (least privilege): the owner opens one.
  await signIn(page, DEV.owner);
  await useCentro(page);
  await page.goto('/pacientes');
  // The development seed has patients in Aurora Centro.
  const first = page.getByRole('table').getByRole('link').first();
  await expect(first).toBeVisible();
  await first.click();
  await page.getByRole('tab', { name: 'Financeiro' }).click();
  await expect(page.getByText('Em breve')).toHaveCount(0);
  await expect(page.getByText(/Nenhuma cobrança|Cobranças/).first()).toBeVisible();
});
