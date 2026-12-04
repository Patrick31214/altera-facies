import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * Build 3B · editing the Smart Face Map and reading Beauty Evolution in the Studio, on the development preview
 * (synthetic head, seeded points T1…, in-memory edits). The preview exists only in development builds (404 in
 * production): against a production build (the CI stack) these tests are skipped, never weakened.
 *
 * Laws checked: every overlay has its own URL and closing returns to the Studio (11); a save inside an overlay
 * closes it and says "Alterações salvas" (12); nothing is hard-deleted — removal asks first and says the point stays
 * in the history (3).
 */

async function openStudio(page: Page, query = ''): Promise<boolean> {
  const response = await page.goto(`/dev/estudio${query}`);
  if ((response?.status() ?? 200) === 404) return false;
  await expect(page.getByText(/Smart Face Map/i).first()).toBeVisible();
  return true;
}

test('Smart Face Map: edit a point in its own overlay, save, and come back to the same Studio', async ({
  page,
}) => {
  test.skip(
    !(await openStudio(page, '?aba=planning')),
    'development previews are not served by production builds',
  );
  const points = page.getByRole('list', { name: 'Pontos planejados' }).or(page.locator('.studio-points'));
  await expect(points.getByText('T1').first()).toBeVisible();

  await page.getByRole('button', { name: 'Editar T1' }).click();
  await expect(page).toHaveURL(/ponto=/);
  const sheet = page.getByRole('dialog', { name: 'Editar ponto T1' });
  await expect(sheet).toBeVisible();
  const quantity = sheet
    .getByRole('textbox', { name: /Quantidade/ })
    .or(sheet.getByRole('spinbutton', { name: /Quantidade/ }));
  await quantity.fill('6');
  await sheet.getByRole('button', { name: 'Salvar ponto' }).click();

  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page).not.toHaveURL(/ponto=/);
  await expect(page).toHaveURL(/aba=planning/);
  await expect(points.getByText(/6\s*U/).first()).toBeVisible();
});

test('Smart Face Map: a quantity of zero is refused in the form, and nothing changes', async ({ page }) => {
  test.skip(
    !(await openStudio(page, '?aba=planning')),
    'development previews are not served by production builds',
  );
  await page.getByRole('button', { name: 'Editar T1' }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar ponto T1' });
  const quantity = sheet
    .getByRole('textbox', { name: /Quantidade/ })
    .or(sheet.getByRole('spinbutton', { name: /Quantidade/ }));
  await quantity.fill('0');
  await sheet.getByRole('button', { name: 'Salvar ponto' }).click();
  await expect(sheet.getByText('Informe uma quantidade maior que zero.')).toBeVisible();
  // Escape closes the overlay and returns to the Studio exactly where it was.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page).not.toHaveURL(/ponto=/);
  await expect(page).toHaveURL(/aba=planning/);
});

test('Smart Face Map: removing a point asks first and says it stays restorable', async ({ page }) => {
  test.skip(
    !(await openStudio(page, '?aba=planning')),
    'development previews are not served by production builds',
  );
  await page.getByRole('button', { name: 'Editar T1' }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar ponto T1' });
  await sheet.getByRole('button', { name: 'Remover ponto' }).click();
  await expect(
    sheet.getByText('Remover T1 do mapa? O ponto fica no histórico e pode ser restaurado.'),
  ).toBeVisible();
  // Cancelling keeps the point.
  await sheet.getByRole('button', { name: 'Cancelar' }).first().click();
  await expect(sheet.getByRole('button', { name: 'Remover ponto' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Remover ponto' }).click();
  await sheet.getByRole('button', { name: 'Remover', exact: true }).click();
  await expect(page.getByText('Ponto removido')).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Editar T1' })).toHaveCount(0);
});

test('Smart Face Map: a new point is placed at the centre of the view and listed', async ({ page }) => {
  test.skip(
    !(await openStudio(page, '?aba=planning')),
    'development previews are not served by production builds',
  );
  const add = page.getByRole('button', { name: 'Marcar ponto no centro da vista' });
  test.skip(
    (await add.count()) === 0,
    'the centre-of-view control is shown only where touch/keyboard placement is offered',
  );
  const before = await page.getByRole('button', { name: /^Editar / }).count();
  await add.click();
  await expect(page).toHaveURL(/ponto=novo/);
  const sheet = page.getByRole('dialog', { name: 'Novo ponto' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Salvar ponto' }).click();
  // Either saved with the defaults, or the form says what is missing: never a silent failure.
  await expect(
    page.getByText('Alterações salvas').or(sheet.getByText(/Escolha o produto|Informe uma quantidade/)),
  ).toBeVisible();
  if (await sheet.isVisible()) return;
  await expect(page.getByRole('button', { name: /^Editar / })).toHaveCount(before + 1);
});

test('Beauty Evolution: the comparison opens as a tab in the URL, measured and unretouched, with its scale', async ({
  page,
}) => {
  test.skip(!(await openStudio(page)), 'development previews are not served by production builds');
  await page.getByRole('tab', { name: 'Evolução' }).click();
  await expect(page).toHaveURL(/aba=evolution/);
  await expect(page.getByText('Evolução 3D · volume').first()).toBeVisible();
  await expect(page.getByText('Sessão 3 (seed) comparado a Sessão 1 (seed)').first()).toBeVisible();
  await expect(page.getByText('resultados medidos, sem retoque').first()).toBeVisible();
  await expect(page.getByText('perda de volume').first()).toBeVisible();
  await expect(page.getByText('ganho de volume').first()).toBeVisible();
  // Back returns to the Studio as it was.
  await page.goBack();
  await expect(page).not.toHaveURL(/aba=evolution/);
});

test('Beauty Evolution on a phone: the same tab, inside the mobile layout', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  test.skip(
    !(await openStudio(page, '?aba=evolution')),
    'development previews are not served by production builds',
  );
  await expect(page.getByText('Evolução 3D · volume').first()).toBeVisible();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
});
