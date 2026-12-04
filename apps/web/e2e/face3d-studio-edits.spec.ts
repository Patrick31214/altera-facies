import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';
import { studioWithOwnSession } from './studio';

/**
 * Build 3B · editing the Smart Face Map and reading Beauty Evolution in the REAL 3D Studio (/estudio-3d/<patient>),
 * on the synthetic test patient of the end-to-end stack (Build 6A, apps/api/scripts/seed-studio-e2e.ts): two finished
 * heads built from the face engine's synthetic test head — the second with measured volume changes — and, for each
 * test, a session of its own with the planned point T1.
 *
 * Laws checked: every overlay has its own URL and closing returns to the Studio (11); a save inside an overlay
 * closes it and says "Alterações salvas" (12); nothing is hard-deleted — removal asks first and says the point stays
 * in the history (3).
 */

async function openStudio(page: Page, tab: 'planning' | 'evolution' | null = 'planning'): Promise<string> {
  await signIn(page, DEV.owner);
  const { url } = await studioWithOwnSession(page, tab);
  await page.goto(url);
  // The patient's Studio is open (on a phone the map panel waits behind its tab).
  await expect(page.getByRole('heading', { level: 1, includeHidden: true })).toContainText('Paciente Estúdio 3D (teste)');
  return url;
}

test('Smart Face Map: edit a point in its own overlay, save, and come back to the same Studio', async ({
  page,
}) => {
  await openStudio(page);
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
  await openStudio(page);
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
  await openStudio(page);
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
  // Confirmed, and restorable at once: the confirmation offers to undo the removal.
  await expect(page.locator('.af-toast__title').getByText('Ponto removido').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Desfazer' }).first()).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Editar T1' })).toHaveCount(0);
});

test('Smart Face Map: a new point is placed at the centre of the view and listed', async ({ page }) => {
  await openStudio(page);
  // The centre-of-view control: placing a point without a pointer (touch and keyboard).
  const add = page.getByRole('button', { name: 'Marcar ponto no centro da vista' });
  await expect(add).toBeEnabled({ timeout: 60_000 });
  const before = await page.getByRole('button', { name: /^Editar / }).count();
  await add.click();
  await expect(page).toHaveURL(/ponto=novo/);
  const sheet = page.getByRole('dialog', { name: 'Novo ponto' });
  await expect(sheet).toBeVisible();
  // The centre of the view lies outside the mapped regions: the form asks for what it cannot infer.
  await sheet.getByRole('button', { name: 'Salvar ponto' }).click();
  await expect(sheet.getByText('Escolha a região de tratamento.')).toBeVisible();
  await expect(sheet.getByText('Informe uma quantidade maior que zero.')).toBeVisible();
  // The product and its lot come from the clinic's stock (Aurora keeps a toxin).
  await expect(sheet.getByRole('combobox', { name: 'Produto', exact: true })).not.toHaveText(/Selecionar/);
  await sheet.getByRole('combobox', { name: /Região de tratamento/ }).click();
  await page.getByRole('option', { name: 'Glabela' }).click();
  await sheet.getByRole('spinbutton', { name: /Quantidade/ }).fill('2');
  await sheet.getByRole('button', { name: 'Salvar ponto' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page).not.toHaveURL(/ponto=/);
  await expect(page.getByRole('button', { name: /^Editar / })).toHaveCount(before + 1);
});

test('Beauty Evolution: the comparison opens as a tab in the URL, measured and unretouched, with its scale', async ({
  page,
}) => {
  await openStudio(page, null);
  await page.getByRole('tab', { name: 'Evolução' }).click();
  await expect(page).toHaveURL(/aba=evolution/);
  await expect(page.getByText('Evolução 3D · volume').first()).toBeVisible();
  // The newest head compared to the oldest one of the patient.
  await expect(page.getByText(/comparado a/).first()).toBeVisible();
  await expect(page.getByText('resultados medidos, sem retoque').first()).toBeVisible();
  await expect(page.getByText('perda de volume').first()).toBeVisible();
  await expect(page.getByText('ganho de volume').first()).toBeVisible();
  // Back returns to the Studio as it was.
  await page.goBack();
  await expect(page).not.toHaveURL(/aba=evolution/);
});

test('Beauty Evolution on a phone: the same tab, inside the mobile layout', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStudio(page, 'evolution');
  await expect(page.getByRole('tab', { name: 'Evolução' })).toHaveAttribute('aria-selected', 'true');
  // On a phone the comparison's panel opens from the bottom bar, over the head.
  await page.getByRole('button', { name: 'Evolução', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Evolução' });
  await expect(sheet.getByText('Evolução 3D · volume')).toBeVisible();
  await expect(sheet.getByText('resultados medidos, sem retoque')).toBeVisible();
  await expect(sheet.getByText('ganho de volume')).toBeVisible();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
});
