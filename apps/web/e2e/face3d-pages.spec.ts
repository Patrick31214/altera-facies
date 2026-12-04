import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, useUnit } from './fixtures';

/**
 * Build 3B · the clinic pages of the 3D modules. CI runs without a face engine and without licensed packs: the
 * pages must render their honest states (models "Em breve", nothing synthesised), never fail.
 *
 * A patient's own Studio opens from the patient record (Aurora Centro's seeded patient Helena): the face sources
 * and "Novo 3D por fotos", whose photo flow asks for consent first and says what generating costs.
 */

/** Selects Clínica Aurora · Aurora Centro (the unit the seed fills) and returns Helena's patient id. */
async function helena(page: Page): Promise<string> {
  const session = (await (await page.request.get('/v1/auth/session')).json()) as { memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[] };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinicId = m.clinics.find((c) => c.name === 'Aurora Centro')!.id;
  const host = new URL(page.url()).hostname;
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: host, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: host, path: '/' },
  ]);
  const found = (await (await page.request.get('/v1/patients?q=Helena', { headers: { 'x-org-id': m.organizationId, 'x-clinic-id': clinicId } })).json()) as { items: { id: string }[] };
  return found.items[0]!.id;
}

test('a patient’s Studio opens from the record, with the photo flow asking consent and showing the cost', async ({ page }) => {
  await signIn(page, DEV.owner);
  const id = await helena(page);
  await page.goto(`/pacientes/${id}?aba=fotos`);
  await page.locator(`main a[href="/estudio-3d/${id}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/estudio-3d/${id}`));
  await expect(page.getByRole('radiogroup', { name: 'Rosto' })).toBeVisible();
  const fromPhotos = page.getByRole('link', { name: 'Novo 3D por fotos' }).or(page.getByRole('button', { name: 'Novo 3D por fotos' }));
  await expect(fromPhotos.first()).toBeVisible();
  // The cost is said before anything starts; nothing runs until the professional confirms.
  await expect(page.getByText(/gera custo e só começa quando você confirmar/).first()).toBeVisible();
  await fromPhotos.first().click();
  await expect(page.getByText(/consent/i).first()).toBeVisible();
});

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
  // The owner works in two units: the Studio searches the patients of the chosen one.
  await useUnit(page);
  await page.goto('/estudio-3d');
  const open = page.getByRole('button', { name: 'Abrir paciente' });
  // The owner searches patients (patients.read): the button is there.
  await expect(open).toBeVisible();
  await open.click();
  await expect(page).toHaveURL(/buscar=1/);
  const sheet = page.getByRole('dialog', { name: 'Abrir o Estúdio de um paciente' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('searchbox')).toBeVisible();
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
  await expect(page.getByRole('searchbox', { name: 'Buscar paciente' }).or(page.getByText(/Escolha uma unidade|Sem acesso/))).toBeVisible();
});

test('the AR mirror without a patient renders without a face engine', async ({ page }) => {
  await signIn(page, DEV.owner);
  const response = await page.goto('/espelho-ar');
  expect(response?.status() ?? 200).toBeLessThan(500);
  await expect(page.getByText(/Espelho muscular ao vivo|Escolha uma unidade|Sem acesso|Não incluído no plano/).first()).toBeVisible();
});
