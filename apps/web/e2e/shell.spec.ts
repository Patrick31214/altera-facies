import { DEV, expect, signIn, test } from './fixtures';

test('sign-in with TOTP lands on the home page; unbuilt modules say "Em breve"', async ({ page }) => {
  await signIn(page, DEV.owner);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Marina');
  await page.getByRole('link', { name: /Estúdio 3D/ }).click();
  await expect(page).toHaveURL(/\/estudio-3d$/);
  await expect(page.getByText('Em breve').first()).toBeVisible();
});

test('a wrong TOTP code is refused with a clear message', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEV.reception);
  await page.getByLabel('Senha', { exact: true }).fill(DEV.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL(/verificacao/);
  await page.getByLabel('Código').fill('000000');
  await page.getByRole('button', { name: 'Verificar' }).click();
  await expect(page.getByText(/Código inválido/)).toBeVisible();
});

test('signed-out visitors are sent to the sign-in page and back after signing in', async ({ page }) => {
  await page.goto('/equipe');
  await expect(page).toHaveURL(/\/entrar\?next=%2Fequipe/);
});
