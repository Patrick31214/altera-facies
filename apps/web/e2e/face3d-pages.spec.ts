import { randomUUID } from 'node:crypto';
import { DEV, expect, signIn, test } from './fixtures';

/**
 * Build 3B · the clinic pages of the 3D modules. CI runs without a face engine and without licensed packs: the
 * pages must render their honest states (models "Em breve", nothing synthesised), never fail.
 *
 * A patient's own Studio (/estudio-3d/<patient>) is not covered here: patients are created through the patients
 * module, whose web pages are not built yet, and the development seed has no patients. Its pure logic is covered
 * by the unit tests (src/features/face3d/pages/pages.test.ts).
 */

test('the 3D Studio shows the reference models as "Em breve" without licensed packs', async ({ page }) => {
  await signIn(page, DEV.owner);
  const response = await page.goto('/estudio-3d');
  expect(response?.status() ?? 200).toBeLessThan(500);
  const face = page.getByRole('radiogroup', { name: 'Rosto' });
  await expect(face).toBeVisible();
  await expect(face.getByText('Modelo feminino')).toBeVisible();
  await expect(face.getByText('Modelo masculino')).toBeVisible();
  await expect(face.getByText('Em breve')).toHaveCount(2);
});

test('the patient search opens over the Studio with its own URL and closing returns there', async ({ page }) => {
  await signIn(page, DEV.owner);
  await page.goto('/estudio-3d');
  const open = page.getByRole('button', { name: 'Abrir paciente' });
  test.skip((await open.count()) === 0, 'this account cannot search patients');
  await open.click();
  await expect(page).toHaveURL(/buscar=1/);
  const sheet = page.getByRole('dialog', { name: 'Abrir o Estúdio de um paciente' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('searchbox').or(sheet.getByLabel('Buscar paciente'))).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page).not.toHaveURL(/buscar=1/);
  await expect(page.getByRole('radiogroup', { name: 'Rosto' })).toBeVisible();
});

test('a Studio link to a patient that does not exist shows a clear state', async ({ page }) => {
  await signIn(page, DEV.owner);
  const response = await page.goto(`/estudio-3d/${randomUUID()}`);
  expect(response?.status() ?? 200).toBeLessThan(500);
  await expect(page.getByText(/Paciente não encontrado|Escolha uma unidade|Sem acesso|Não incluído no plano/).first()).toBeVisible();
});

test('Face AI starts with the patient search', async ({ page }) => {
  await signIn(page, DEV.owner);
  const response = await page.goto('/face-ai');
  expect(response?.status() ?? 200).toBeLessThan(500);
  await expect(page.getByRole('heading', { name: 'Face AI', level: 1 })).toBeVisible();
  await expect(page.getByLabel('Buscar paciente').or(page.getByText(/Escolha uma unidade|Sem acesso/))).toBeVisible();
});

test('the AR mirror without a patient renders without a face engine', async ({ page }) => {
  await signIn(page, DEV.owner);
  const response = await page.goto('/espelho-ar');
  expect(response?.status() ?? 200).toBeLessThan(500);
  await expect(page.getByText(/Espelho muscular ao vivo|Escolha uma unidade|Sem acesso|Não incluído no plano/).first()).toBeVisible();
});
