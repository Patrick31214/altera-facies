import { acceptInvitation, codeFor, expect, invitedPatient, staffSession, test, type Staff } from './fixtures';

/**
 * Privacy self-service (LGPD): from the profile to "Privacidade e seus dados", the DPO card, a
 * correction request (cancelled), a copy of the data built by the worker and downloaded after a
 * code sent by e-mail.
 */
let staff: Staff;

test.beforeAll(async () => {
  staff = await staffSession();
});

test.afterAll(async () => {
  await staff.dispose();
});

test('privacy: consents, correction request, data copy with a code', async ({ page }) => {
  const { email, invitePath } = await invitedPatient(staff, 'Marta');
  await acceptInvitation(page, invitePath, email);

  // ── From the profile (no "Em breve" any more) ──
  await page.goto('/perfil');
  await expect(page.getByText('Em breve')).toHaveCount(0);
  await page.locator('#conteudo').getByRole('link', { name: 'Privacidade e seus dados' }).click();
  await expect(page).toHaveURL(/\/privacidade$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacidade e seus dados');
  await expect(page.getByText('Encarregado de dados').first()).toBeVisible();
  await expect(page.getByText(/A clínica responde aos pedidos em até \d+ dias\./)).toBeVisible();

  // ── A correction request, then cancelled ──
  await page.getByRole('button', { name: /Corrigir um dado/ }).click();
  await expect(page).toHaveURL(/[?&]pedir=correcao/);
  const form = page.getByRole('dialog', { name: 'Corrigir um dado' });
  await form.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(form.getByText('Escolha o que precisa ser corrigido.')).toBeVisible();
  await form.getByRole('combobox').click();
  await page.getByRole('option', { name: 'Endereço' }).click();
  await form.getByLabel('Conte o que está errado e como deveria ser').fill('O número da casa é 120, não 12.');
  await form.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.getByText('Pedido enviado').first()).toBeVisible();
  await expect(page).toHaveURL(/[?&]pedido=/);
  const request = page.getByRole('dialog', { name: 'Pedido: Correção' });
  await expect(request.getByText('O número da casa é 120, não 12.')).toBeVisible();
  await expect(request.getByText('A clínica ainda não respondeu.')).toBeVisible();
  await request.getByRole('button', { name: 'Cancelar pedido' }).click();
  await page.getByRole('alertdialog', { name: 'Cancelar este pedido?' }).getByRole('button', { name: 'Cancelar pedido' }).click();
  await expect(page.getByText('Pedido cancelado').first()).toBeVisible();

  // ── A copy of the data: built by the worker, downloaded after a code ──
  await page.goto('/privacidade?pedir=copia');
  await page.getByRole('dialog', { name: 'Baixar uma cópia dos meus dados' }).getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.getByText('Pedido enviado').first()).toBeVisible();
  const exportSheet = page.getByRole('dialog', { name: 'Pedido: Cópia dos dados' });
  await expect(async () => {
    await page.reload();
    await expect(exportSheet.getByRole('button', { name: 'Baixar arquivo' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  const asked = Date.now();
  await exportSheet.getByRole('button', { name: 'Baixar arquivo' }).click();
  await expect(exportSheet.getByText(/Enviamos um código para/)).toBeVisible();
  await exportSheet.getByLabel('Código').fill(await codeFor(email, asked));
  const download = page.waitForEvent('download');
  await exportSheet.getByRole('button', { name: 'Baixar', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/^dados-AF-\d+-\d{4}-\d{2}-\d{2}\.zip$/);
  await expect(exportSheet.getByText('Baixado: 1 vez(es)')).toBeVisible();
});
