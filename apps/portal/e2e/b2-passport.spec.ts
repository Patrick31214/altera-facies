import { acceptInvitation, expect, invitedPatient, staffSession, test, type Staff } from './fixtures';

/**
 * Beauty Passport in the portal: the patient opens the Passaporte tab, shares a link protected by
 * a code, a visitor opens the public page (no sign-in), the opening appears in the patient's
 * list, and the patient ends the link, after which the public page says so.
 */
let staff: Staff;

test.beforeAll(async () => {
  staff = await staffSession();
});

test.afterAll(async () => {
  await staff.dispose();
});

test('share the Passport with a code, see the opening, end the link', async ({ page, browser }) => {
  const { email, invitePath } = await invitedPatient(staff, 'Lívia');
  await acceptInvitation(page, invitePath, email);

  // ── The Passaporte tab (screen 11) ──
  await page.goto('/passaporte');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Passaporte');
  await expect(page.getByText(/^ID AF-/)).toBeVisible();
  await expect(page.getByText('Você ainda não compartilhou o seu passaporte.').first()).toBeVisible();

  // ── Share: the sheet has its own URL ──
  await page.getByRole('button', { name: 'Compartilhar passaporte' }).click();
  await expect(page).toHaveURL(/[?&]compartilhar=1/);
  const sheet = page.getByRole('dialog', { name: 'Compartilhar passaporte' });
  await sheet.getByLabel('Para quem (opcional)').fill('Dra. Ana, dermatologista');
  await sheet.getByText('Proteger com um código').click();
  await sheet.getByLabel('Código de acesso').fill('ROSA42');
  await sheet.getByRole('button', { name: 'Criar link' }).click();
  await expect(sheet.getByText('Confirme a autorização para criar o link.')).toBeVisible();
  await sheet.getByText(/Autorizo mostrar estes dados de saúde/).click();
  await sheet.getByRole('button', { name: 'Criar link' }).click();

  const ready = page.getByRole('dialog', { name: 'Seu link está pronto' });
  await expect(ready).toBeVisible();
  await expect(ready.getByRole('img', { name: 'Ou mostre este QR code' })).toBeVisible();
  const url = await ready.getByRole('textbox').inputValue();
  expect(url).toMatch(/\/p\/[A-Za-z0-9_-]{43}$/);
  await ready.getByRole('button', { name: 'Concluir' }).click();
  await expect(page).not.toHaveURL(/compartilhar=/);
  await expect(page.getByRole('button', { name: /Dra\. Ana, dermatologista/ })).toBeVisible();

  // ── A visitor opens the public page: preview first, then the code ──
  const visitor = await browser.newContext();
  const other = await visitor.newPage();
  const response = await other.goto(new URL(url).pathname);
  expect(response?.headers()['cache-control']).toContain('no-store');
  expect(response?.headers()['x-robots-tag']).toContain('noindex');
  await expect(other.getByRole('heading', { name: 'Passaporte de tratamentos' })).toBeVisible();
  await expect(other.getByText('Para Dra. Ana, dermatologista')).toBeVisible();
  await other.getByLabel('Código de acesso').fill('ERRADO1');
  await other.getByRole('button', { name: 'Ver o passaporte' }).click();
  await expect(other.getByText(/Código incorreto\. Tentativas restantes: 4\./)).toBeVisible();
  await other.getByLabel('Código de acesso').fill('rosa42');
  await other.getByRole('button', { name: 'Ver o passaporte' }).click();
  await expect(other.getByText('Lívia Teste')).toBeVisible();
  await expect(other.getByText('Cada abertura é registrada e mostrada ao paciente.')).toBeVisible();

  // ── The patient sees the opening ──
  await page.reload();
  await page.getByRole('button', { name: /Dra\. Ana, dermatologista/ }).click();
  await expect(page).toHaveURL(/[?&]link=/);
  const detail = page.getByRole('dialog', { name: 'Dra. Ana, dermatologista' });
  await expect(detail.getByText('Aberturas: 1')).toBeVisible();

  // ── End the link ──
  await detail.getByRole('button', { name: 'Encerrar link' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Encerrar este link?' });
  await confirm.getByLabel('Motivo (opcional)').fill('Consulta já feita');
  await confirm.getByRole('button', { name: 'Encerrar link' }).click();
  await expect(page.getByText('Link encerrado').first()).toBeVisible();
  await expect(detail.getByText('Encerrado', { exact: true })).toBeVisible();

  // ── The public page now says the link was ended ──
  await other.goto(new URL(url).pathname);
  await expect(other.getByRole('heading', { name: 'Este link foi encerrado' })).toBeVisible();
  await visitor.close();
});

test('an unknown link shows "not found" without signing in', async ({ page }) => {
  const response = await page.goto('/p/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Link não encontrado' })).toBeVisible();
  await expect(page).not.toHaveURL(/entrar/);
});
