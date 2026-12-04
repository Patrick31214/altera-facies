import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Smart Stock & Purchase (/estoque), end to end over the development seed: the overview with the
 * hyaluronidase card and filters in the URL; receiving a lot over the page with the package price
 * turned into the cost per stock unit; a lot opened from the lots tab (FEFO order) and closed back
 * to the same tab; a supplier registered, a purchase order drafted, sent and received (which creates
 * the lot); and a purchase suggestion generated and opened, ordering nothing by itself.
 */
test.describe.configure({ mode: 'serial' });

/** Selects Clínica Aurora · Aurora Centro (the unit the stock seed fills). */
async function useCentro(page: Page) {
  const res = await page.request.get('/v1/auth/session');
  expect(res.ok()).toBeTruthy();
  const session = (await res.json()) as {
    memberships: {
      organizationId: string;
      organizationName: string;
      clinics: { id: string; name: string }[];
    }[];
  };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinicId = m.clinics.find((c) => c.name === 'Aurora Centro')!.id;
  const url = new URL(page.url());
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: url.hostname, path: '/' },
  ]);
}

/** A date `offset` days from today in the dev clinics’ time zone (expiry is checked against the local date). */
const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + offset * 86_400_000));
/** The date fields are typed as dd/mm/aaaa (pt-BR). */
const typed = (offset: number) => day(offset).split('-').reverse().join('/');
const lotCode = `E2E-${unique()}`.toUpperCase();
const supplierName = `Distribuidora Teste ${unique()}`;

test('overview: the hyaluronidase card, the unit figures and filters kept in the URL', async ({ page }) => {
  await signIn(page, DEV.owner);
  await useCentro(page);
  await page.goto('/estoque');
  await expect(page.getByRole('heading', { name: 'Estoque', level: 1 })).toBeVisible();
  const card = page.locator('#hialuronidase');
  await expect(card).toBeVisible();
  await expect(card.getByText('Hialuronidase').first()).toBeVisible();
  await expect(
    card.getByText(/Em estoque|Abaixo do mínimo|Sem hialuronidase|Sem preenchedores/).first(),
  ).toBeVisible();

  // A figure goes straight to the filtered lots tab.
  await page.getByRole('link', { name: /Vencem em 30 dias/ }).click();
  await expect(page).toHaveURL(/aba=lotes/);
  await expect(page).toHaveURL(/validade=30/);
  await expect(page.getByRole('tab', { name: 'Lotes', selected: true })).toBeVisible();

  // The section link of the Daily Briefing lands on the card.
  await page.goto('/estoque?secao=hialuronidase');
  await expect(card).toBeInViewport();
});

test('receives a lot over the page: the package price becomes the cost per stock unit', async ({ page }) => {
  await signIn(page, DEV.owner);
  await useCentro(page);
  await page.goto('/estoque?aba=lotes');
  await page.getByRole('link', { name: 'Receber mercadoria' }).click();
  await expect(page).toHaveURL(/\/estoque\/receber/);
  const sheet = page.getByRole('dialog', { name: 'Receber mercadoria' });
  await expect(sheet).toBeVisible();

  await sheet.getByRole('combobox', { name: 'Produto' }).click();
  await page.getByRole('option', { name: /Botox 100U/ }).click();
  await sheet.getByLabel('Código do lote').fill(lotCode);
  await sheet.getByLabel('Validade').fill(typed(200));
  await sheet.getByLabel('Embalagens').fill('2');
  // R$ 1.200,00 for a 100 U vial: R$ 12,00 per U.
  await sheet.getByLabel('Preço por embalagem').fill('1200,00');
  await expect(sheet.getByText('Custo por unidade de estoque')).toBeVisible();
  await expect(sheet.getByText(/R\$\s?12,00 por U/)).toBeVisible();

  // An expired date is refused on the spot.
  await sheet.getByLabel('Validade').fill(typed(-1));
  await expect(sheet.getByText('Lote vencido: não pode entrar nem ser usado.')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Dar entrada' })).toBeDisabled();
  await sheet.getByLabel('Validade').fill(typed(200));

  await sheet.getByRole('button', { name: 'Dar entrada' }).click();
  await expect(page.getByText('Lote recebido', { exact: true })).toBeVisible();
  // Closing returns to the tab it was opened from.
  await expect(page).toHaveURL(/\/estoque\?aba=lotes/);
  await expect(sheet).toBeHidden();
});

test('opens the received lot from the lots tab and closes back to the same tab and filters', async ({
  page,
}) => {
  await signIn(page, DEV.owner);
  await useCentro(page);
  await page.goto('/estoque?aba=lotes');
  await page.getByRole('searchbox', { name: 'Buscar pelo código do lote' }).fill(lotCode.toLowerCase());
  await expect(page).toHaveURL(/lote=/);
  await page
    .getByRole('link', { name: new RegExp(lotCode) })
    .first()
    .click();
  await expect(page).toHaveURL(/\/estoque\/lotes\/[0-9a-f-]{36}/);
  const sheet = page.getByRole('dialog', { name: 'Lote' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText(lotCode).first()).toBeVisible();
  await expect(sheet.getByText('Custo por unidade de estoque')).toBeVisible();
  await expect(sheet.getByText(/R\$\s?12,00 por U/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/aba=lotes/);
  await expect(page).toHaveURL(/lote=/);
});

test('registers a supplier, drafts, sends and receives a purchase order', async ({ page }) => {
  await signIn(page, DEV.owner);
  await useCentro(page);

  // Supplier
  await page.goto('/estoque?aba=fornecedores');
  await page.getByRole('link', { name: 'Novo fornecedor' }).click();
  await expect(page).toHaveURL(/\/estoque\/fornecedores\/novo/);
  const supplierSheet = page.getByRole('dialog', { name: 'Novo fornecedor' });
  await supplierSheet.getByLabel('Nome', { exact: true }).fill(supplierName);
  await supplierSheet.getByRole('button', { name: 'Cadastrar fornecedor' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page).toHaveURL(/aba=fornecedores/);
  await expect(page.getByRole('link', { name: new RegExp(supplierName) }).first()).toBeVisible();

  // Draft
  await page.goto('/estoque?aba=pedidos');
  await page.getByRole('link', { name: 'Novo pedido' }).click();
  await expect(page).toHaveURL(/\/estoque\/pedidos\/novo/);
  const draft = page.getByRole('dialog', { name: 'Novo pedido de compra' });
  await draft.getByRole('combobox', { name: 'Fornecedor' }).click();
  await page.getByRole('option', { name: new RegExp(supplierName) }).click();
  await draft.getByRole('button', { name: 'Adicionar item' }).click();
  await draft.getByRole('combobox', { name: 'Produto' }).first().click();
  await page
    .getByRole('option', { name: /Hialuronidase/ })
    .first()
    .click();
  await draft.getByLabel('Embalagens').first().fill('2');
  await draft.getByLabel('Preço por embalagem').first().fill('450,00');
  await draft.getByRole('button', { name: 'Criar rascunho' }).click();
  await expect(page.getByText('Rascunho do pedido criado').first()).toBeVisible();
  await expect(page).toHaveURL(/aba=pedidos/);

  // Send
  await page.goto('/estoque?aba=pedidos&situacao=rascunho');
  await page
    .getByRole('link', { name: new RegExp(supplierName) })
    .first()
    .click();
  await expect(page).toHaveURL(/\/estoque\/pedidos\/[0-9a-f-]{36}/);
  const order = page.getByRole('dialog', { name: 'Pedido de compra' });
  await expect(order.getByText('Rascunho').first()).toBeVisible();
  await order.getByRole('button', { name: 'Enviar ao fornecedor' }).click();
  await order.getByLabel('Previsão de entrega').fill(typed(5));
  await order.getByRole('button', { name: 'Confirmar envio' }).click();
  await expect(page.getByText('Pedido marcado como enviado').first()).toBeVisible();

  // Receive: one lot per printed code; the order becomes received.
  await page.goto('/estoque?aba=pedidos&situacao=enviados');
  await page
    .getByRole('link', { name: new RegExp(supplierName) })
    .first()
    .click();
  await order.getByRole('button', { name: 'Receber mercadoria' }).click();
  await expect(page).toHaveURL(/acao=receber/);
  await order.getByLabel('Código do lote').first().fill(`HY-${lotCode}`);
  await order.getByLabel('Validade').first().fill(typed(400));
  // The invoice price per package shows what one stock unit will cost.
  await expect(order.getByText('Custo por unidade de estoque').first()).toBeVisible();
  await order.getByRole('button', { name: 'Confirmar recebimento' }).click();
  await expect(page.getByText('Mercadoria recebida').first()).toBeVisible();

  await page.goto('/estoque?aba=pedidos&situacao=recebidos');
  await page
    .getByRole('link', { name: new RegExp(supplierName) })
    .first()
    .click();
  await expect(order.getByText('Recebido', { exact: true }).first()).toBeVisible();
  await expect(order.getByText(new RegExp(`Lote HY-${lotCode}`))).toBeVisible();
});

test('generates a purchase suggestion and opens it; nothing is ordered without confirmation', async ({
  page,
}) => {
  await signIn(page, DEV.owner);
  await useCentro(page);
  await page.goto('/estoque?aba=sugestoes');
  await page.getByRole('button', { name: 'Gerar sugestão' }).click();
  await expect(page).toHaveURL(/\/estoque\/sugestoes\/[0-9a-f-]{36}/);
  const sheet = page.getByRole('dialog', { name: 'Sugestão de compra' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('Aberta').first()).toBeVisible();
  await expect(
    sheet
      .getByRole('button', { name: 'Criar rascunhos de pedido' })
      .or(sheet.getByText(/Nada a comprar agora/)),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/aba=sugestoes/);
});

test('a professional sees stock and lots but no purchasing tabs or receiving', async ({ page }) => {
  await signIn(page, DEV.professional);
  await useCentro(page);
  await page.goto('/estoque');
  await expect(page.getByRole('heading', { name: 'Estoque', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Lotes' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Pedidos' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Fornecedores' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Receber mercadoria' })).toHaveCount(0);
});
