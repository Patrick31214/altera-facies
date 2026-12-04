import { acceptInvitation, codeFor, expect, invitedPatient, signInByEmail, staffSession, test, type Staff } from './fixtures';

/**
 * The patient's way in: the clinic invites, the patient confirms the contact with a code, uses
 * the portal, signs out and back in. Runs on a phone (bottom tabs) and on a desktop (side nav).
 */
let staff: Staff;

test.beforeAll(async () => {
  staff = await staffSession();
});

test.afterAll(async () => {
  await staff.dispose();
});

test('signed-out visitors go to sign-in and come back where they were going', async ({ page }) => {
  await page.goto('/consultas');
  await expect(page).toHaveURL(/\/entrar\?next=%2Fconsultas/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Entrar no portal do paciente');
  await expect(page.getByRole('button', { name: 'Receber código' })).toBeVisible();
});

test('a broken invitation link says so and offers the sign-in', async ({ page }) => {
  await page.goto('/convite/this-is-not-a-real-invitation-token');
  await expect(page.getByText('Este convite não é mais válido. Peça um novo à clínica.').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Já tenho acesso: entrar' })).toBeVisible();
});

test('invitation, home, sections, devices, sign out and sign in again', async ({ page }) => {
  const { email, invitePath } = await invitedPatient(staff, 'Helena');

  // ── Accept the clinic's invitation (code by e-mail) ──
  await acceptInvitation(page, invitePath, email);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Olá, Helena');
  await expect(page.getByText('Próxima consulta').first()).toBeVisible();
  // The header names the patient's unit.
  await expect(page.getByRole('banner').getByText('Aurora Centro')).toBeVisible();

  // ── Navigation: bottom tabs on phones, side navigation on larger screens ──
  const nav = page.getByRole('navigation', { name: 'Navegação do portal' }).filter({ visible: true });
  await expect(nav).toHaveCount(1);
  for (const [label, path, heading] of [
    ['Consultas', '/consultas', 'Consultas'],
    ['Cuidados', '/cuidados', 'Cuidados'],
    ['Mensagens', '/mensagens', 'Mensagens'],
  ] as const) {
    // The phone tab bar holds five sections (screen 11); Cuidados opens from its home tile there.
    const link = nav.getByRole('link', { name: label });
    if (await link.count()) await link.click();
    else {
      await nav.getByRole('link', { name: 'Início' }).click();
      await page.locator('#conteudo').getByRole('link', { name: new RegExp(`^${label}`) }).click();
    }
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  }
  await expect(page.getByText('Nenhuma mensagem ainda. Escreva para a clínica quando precisar.').first()).toBeVisible();

  // ── A message to the clinic ──
  await page.getByLabel('Escrever para a clínica').fill('Olá! Posso tomar sol depois do procedimento?');
  await page.getByRole('button', { name: 'Enviar' }).click();
  await expect(page.getByText('Olá! Posso tomar sol depois do procedimento?').first()).toBeVisible();

  // ── Photos shared by the clinic (none yet: the empty state, never "Em breve") ──
  await page.goto('/fotos');
  await expect(page.getByText('A clínica ainda não compartilhou fotos com você.').first()).toBeVisible();

  // ── Notifications open over the page, with their own URL; closing returns to it ──
  await page.goto('/consultas');
  await page.getByRole('button', { name: /Avisos/ }).click();
  await expect(page).toHaveURL(/\/consultas\?avisos=1/);
  await expect(page.getByRole('dialog', { name: 'Avisos' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/consultas$/);
  await expect(page.getByRole('dialog', { name: 'Avisos' })).toHaveCount(0);

  // ── Profile: this device is listed; the language is saved on the account ──
  await page.getByRole('link', { name: 'Perfil' }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Perfil');
  await expect(page.getByText('Este aparelho').first()).toBeVisible();
  await expect(page.getByText(/ · Chrome/).first()).toBeVisible();
  await page.getByRole('radio', { name: 'English' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Profile');
  await page.getByRole('radio', { name: 'Português (Brasil)' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Perfil');

  // ── Sign out, then back in with a code ──
  await page.getByRole('button', { name: 'Sair deste aparelho' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/entrar$/);
  await signInByEmail(page, email);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Olá, Helena');

  // ── Sign out everywhere asks first (a modal with its own URL) ──
  await page.goto('/perfil');
  await page.getByRole('button', { name: 'Sair de todos os aparelhos' }).click();
  await expect(page).toHaveURL(/\/perfil\?sair=todos/);
  const dialog = page.getByRole('alertdialog', { name: 'Sair de todos os aparelhos?' });
  await dialog.getByRole('button', { name: 'Sair de todos' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
});

test('a wrong code is refused and says how many tries are left', async ({ page }) => {
  const { email, invitePath } = await invitedPatient(staff, 'Camila');
  await page.goto(invitePath);
  const asked = Date.now();
  await page.getByRole('button', { name: 'Enviar código' }).click();
  // A code that is certainly wrong: the real one plus one.
  const real = Number(await codeFor(email, asked));
  await page.getByLabel('Código de 6 dígitos').fill(String((real + 1) % 1_000_000).padStart(6, '0'));
  await expect(page.getByText(/Código incorreto\. Você ainda tem \d+ tentativas\./)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(invitePath));
});
