import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * Build 3B · the development previews of the 3D building blocks (Studio, guided capture, AR mirror), driven with
 * Chromium's fake camera. They exist only in development builds (404 in production): against a production build
 * (the CI stack) these tests are skipped, never weakened.
 */
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

async function openDev(page: Page, path: string): Promise<boolean> {
  const response = await page.goto(path);
  return (response?.status() ?? 200) !== 404;
}

test('dev Studio: the development patient, its points, the modes in the URL', async ({ page }) => {
  test.skip(!(await openDev(page, '/dev/estudio')), 'development previews are not served by production builds');
  await expect(page.getByText('Paciente de desenvolvimento').first()).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Rosto' })).toBeVisible();
  await expect(page.getByText(/Smart Face Map/i).first()).toBeVisible();
  await expect(page.getByText('T1').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Planejamento' }).click();
  await expect(page).toHaveURL(/aba=planning/);
  await page.goBack();
  await expect(page).not.toHaveURL(/aba=planning/);
});

test('dev capture: consent first, then the camera with the face guide', async ({ page }) => {
  test.skip(!(await openDev(page, '/dev/captura')), 'development previews are not served by production builds');
  await expect(page.getByTestId('dev-consent')).toHaveText(/pendente/);
  await page.getByRole('button', { name: 'Concordo e abrir a câmera' }).click();
  await expect(page.getByTestId('dev-consent')).toHaveText(/registrado/);
  await expect(page.getByLabel('Câmera com o guia do rosto')).toBeVisible();
});

test('dev AR mirror: the camera opens only on an explicit tap; the layers without a pack say "Em breve"', async ({ page }) => {
  test.skip(!(await openDev(page, '/dev/espelho-ar')), 'development previews are not served by production builds');
  await expect(page.getByText('Espelho muscular ao vivo')).toBeVisible();
  await expect(page.getByText('Em breve').first()).toBeVisible();
  await page.getByRole('button', { name: 'Abrir a câmera' }).click();
  await expect(page.getByText('Espelho muscular ao vivo')).toHaveCount(0, { timeout: 30_000 });
});
