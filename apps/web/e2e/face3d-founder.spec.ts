import { DEV, expect, signIn, test } from './fixtures';

/**
 * Build 3B · the Founder's 3D engine page: engine state, the built-in reference heads and the licensed packs.
 * Without licensed packs nothing is faked: the models show "Em breve" and the pack list is empty.
 */
test('the Founder sees the 3D engine, the reference models and the licensed packs', async ({ page }) => {
  await signIn(page, DEV.founder);
  await page.goto('/founder');
  await page.getByRole('link', { name: 'Motor 3D', exact: true }).click();
  await expect(page).toHaveURL(/\/founder\/motor-3d$/);
  await expect(page.getByRole('heading', { name: 'Motor 3D e pacotes' })).toBeVisible();
  const engine = page.getByRole('region', { name: 'Motor 3D' });
  await expect(engine.getByText(/Funcionando|Não configurado|Fora do ar|Novos pedidos pausados/)).toBeVisible();
  await expect(engine.getByText(/na fila · .* processando · .* salvando/)).toBeVisible();
  const models = page.getByRole('region', { name: 'Modelos de referência' });
  await expect(models.getByText('Modelo feminino')).toBeVisible();
  await expect(models.getByText('Modelo masculino')).toBeVisible();
  const packs = page.getByRole('region', { name: 'Pacotes licenciados' });
  await expect(packs).toBeVisible();
  await expect(packs.getByText(/uso comercial/i).first()).toBeVisible();
});

test('a clinic owner cannot open the 3D engine page', async ({ page }) => {
  await signIn(page, DEV.owner);
  const response = await page.goto('/founder/motor-3d');
  // The console layout refuses people without platform permissions (redirect or the forbidden state).
  await expect(page.getByRole('heading', { name: 'Motor 3D e pacotes' })).toHaveCount(0);
  expect(response?.status() ?? 200).toBeLessThan(500);
});
