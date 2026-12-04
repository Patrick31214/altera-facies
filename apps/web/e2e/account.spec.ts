import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { DEV, expect, freshTotp, signIn, test, unique } from './fixtures';

/** E-mails written by the worker (one JSON file per message, names start with a timestamp). */
const MAIL_DIR =
  process.env.MAIL_OUTBOX_DIR ?? fileURLToPath(new URL('../../../.tmp/mail/', import.meta.url));

interface Mail {
  to: string;
  subject: string;
  text: string;
  kind: string;
}

async function waitForMail(to: string, kind: string, after: number): Promise<Mail> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (existsSync(MAIL_DIR)) {
      const names = readdirSync(MAIL_DIR)
        .filter((n) => n.endsWith('.json') && Number.parseInt(n, 10) >= after - 1_000)
        .sort()
        .reverse();
      for (const name of names) {
        const mail = JSON.parse(readFileSync(join(MAIL_DIR, name), 'utf8')) as Mail;
        if (mail.kind === kind && mail.to.toLowerCase() === to.toLowerCase()) return mail;
      }
    }
    if (Date.now() > deadline) throw new Error(`no ${kind} e-mail for ${to} in ${MAIL_DIR}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function csrfOf(context: BrowserContext): Promise<string> {
  const cookie = (await context.cookies()).find((c) => c.name === 'af_csrf' || c.name === '__Host-af_csrf');
  if (!cookie) throw new Error('no CSRF cookie');
  return cookie.value;
}

/** Restores a display name through the API (used to clean up even when an assertion failed). */
async function setDisplayName(request: APIRequestContext, context: BrowserContext, displayName: string) {
  const r = await request.patch('/v1/account/profile', {
    headers: { 'x-csrf-token': await csrfOf(context) },
    data: { displayName },
  });
  expect(r.ok()).toBeTruthy();
}

/**
 * A brand-new staff account: Marina (owner) invites a unique e-mail, the invitee accepts on
 * /convite/<token>, sets up the authenticator app on /entrar/configurar-2fa and acknowledges the
 * recovery codes. Returns the e-mail, password and TOTP secret.
 */
async function newStaffAccount(page: Page, ownerPage: Page) {
  await signIn(ownerPage, DEV.owner);
  const session = (await (await ownerPage.request.get('/v1/auth/session')).json()) as {
    memberships: { organizationId: string }[];
  };
  const email = `conta.${unique()}@aurora.local`;
  const created = await ownerPage.request.post('/v1/team/invitations', {
    headers: {
      'x-csrf-token': await csrfOf(ownerPage.context()),
      'x-org-id': session.memberships[0]!.organizationId,
    },
    data: { email, displayName: 'Helena Prado' },
  });
  expect(created.ok()).toBeTruthy();
  const { link } = (await created.json()) as { link: string };

  await page.goto(new URL(link).pathname);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Convite para Clínica Aurora');
  await expect(page.getByText('Dra. Marina Alves', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Seu nome')).toHaveValue('Helena Prado');
  const password = `uma frase longa ${unique()}`;
  await page.getByLabel('Crie uma senha').fill(password);
  await page.getByRole('button', { name: 'Criar conta' }).click();

  await page.waitForURL(/\/entrar\/configurar-2fa/);
  await expect(page.getByText(/obrigatória para toda a equipe/)).toBeVisible();
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  const secret = (await page.getByLabel('Chave do aplicativo autenticador').innerText()).replace(/\s+/g, '');
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  await page.getByLabel('Código de 6 dígitos').fill(await freshTotp(secret, email));
  await page.getByRole('button', { name: 'Confirmar e ativar' }).click();

  const codes = page.getByRole('list', { name: 'Códigos de recuperação' }).getByRole('listitem');
  await expect(codes).toHaveCount(10);
  const continueButton = page.getByRole('button', { name: 'Continuar para o sistema' });
  await expect(continueButton).toBeDisabled();
  await page.getByRole('checkbox', { name: /Guardei meus códigos/ }).click();
  await continueButton.click();
  await page.waitForURL(/\/inicio/);
  return { email, password, secret };
}

test('profile name is edited in the overlay: it closes, confirms and the page shows the new name', async ({
  page,
}) => {
  await signIn(page, DEV.reception);
  await page.goto('/conta');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Minha conta');
  const original = (await page.getByTestId('account-name').innerText()).trim();
  const renamed = `${original} ${unique()}`;
  try {
    await page.getByRole('link', { name: 'Editar' }).click();
    await expect(page).toHaveURL(/\/conta\/perfil$/);
    const sheet = page.getByRole('dialog', { name: 'Editar perfil' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('E-mail')).toHaveAttribute('readonly', '');
    await sheet.getByLabel('Nome').fill(renamed);
    await page.getByRole('button', { name: 'Salvar' }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
    await expect(page).toHaveURL(/\/conta$/);
    await expect(page.getByTestId('account-name')).toHaveText(renamed);
  } finally {
    await setDisplayName(page.request, page.context(), original);
  }
  await page.reload();
  await expect(page.getByTestId('account-name')).toHaveText(original);
});

test('the profile overlay also opens directly from its URL over "Minha conta"', async ({ page }) => {
  await signIn(page, DEV.finance);
  await page.goto('/conta/perfil');
  await expect(page.getByRole('dialog', { name: 'Editar perfil' })).toBeVisible();
  // The page underneath is "Minha conta" (hidden from assistive tech while the sheet is open).
  await expect(page.locator('h1')).toHaveText('Minha conta');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/conta$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('sessions page lists the current session and the devices', async ({ page }) => {
  await signIn(page, DEV.reception);
  await page.goto('/conta');
  await page.getByRole('link', { name: 'Ver sessões e dispositivos' }).click();
  await expect(page).toHaveURL(/\/conta\/sessoes$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sessões e dispositivos');
  const current = page.getByRole('listitem').filter({ hasText: 'Esta sessão' });
  await expect(current).toHaveCount(1);
  await expect(current.getByRole('button', { name: 'Sair desta sessão' })).toBeVisible();
  await expect(page.getByText('Este dispositivo')).toBeVisible();
});

test('regenerating recovery codes asks for step-up, then shows 10 new codes once', async ({ page }) => {
  await signIn(page, DEV.professional);
  // A fresh sign-in counts as a recent verification for 10 minutes. Simulate the window having
  // expired: the first attempt answers step_up_required exactly like the API does after that.
  let first = true;
  await page.route('**/v1/account/security/recovery-codes', async (route) => {
    if (first && route.request().method() === 'POST') {
      first = false;
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'step_up_required',
            message: 'Confirme sua identidade para continuar.',
            details: {},
            requestId: 'e2e',
          },
        }),
      });
      return;
    }
    await route.continue();
  });
  await page.goto('/conta');
  await page.getByRole('link', { name: 'Gerar novos códigos' }).click();
  await expect(page).toHaveURL(/\/conta\/seguranca\/codigos$/);
  const dialog = page.getByRole('dialog', { name: 'Novos códigos de recuperação' });
  await dialog.getByRole('button', { name: 'Gerar novos códigos' }).click();

  const stepUp = page.getByRole('dialog', { name: 'Confirme que é você' });
  await expect(stepUp).toBeVisible();
  await stepUp.getByLabel('Código de 6 dígitos').fill(await freshTotp(DEV.totpSecret, DEV.professional));
  await stepUp.getByRole('button', { name: 'Confirmar' }).click();
  await expect(stepUp).toBeHidden();

  const codes = dialog.getByRole('list', { name: 'Códigos de recuperação' }).getByRole('listitem');
  await expect(codes).toHaveCount(10);
  await expect(dialog.getByRole('button', { name: 'Baixar .txt' })).toBeVisible();
  const done = dialog.getByRole('button', { name: 'Concluir' });
  await expect(done).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /Guardei meus códigos/ }).click();
  await done.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page.locator('#codigos').getByText('10 de 10 restantes')).toBeVisible();
});

test('the password-reset request always shows the same neutral confirmation', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByRole('link', { name: 'Esqueci a senha' }).click();
  await expect(page).toHaveURL(/\/redefinir-senha/);
  const email = `ninguem.${unique()}@aurora.local`;
  await page.getByLabel('E-mail').fill(email);
  await page.getByRole('button', { name: 'Enviar link' }).click();
  await expect(page.getByText('Verifique seu e-mail')).toBeVisible();
  await expect(page.getByText(`Se houver uma conta com ${email}`)).toBeVisible();
});

test('invalid reset and invitation links show a clear state with the next step', async ({ page }) => {
  await page.goto(`/redefinir-senha/${'x'.repeat(43)}`);
  await expect(page.getByText('Este link não funciona mais')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Pedir novo link' })).toHaveAttribute(
    'href',
    '/redefinir-senha',
  );
  await page.goto(`/convite/${'x'.repeat(43)}`);
  await expect(page.getByText('Este convite não é mais válido')).toBeVisible();
});

test('a new staff account: invitation, forced 2FA, passkey, factor rules and password reset', async ({
  page,
  browser,
}) => {
  // Four TOTP codes for the same new account: each must come from a fresh 30-second step.
  test.setTimeout(240_000);
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  const account = await newStaffAccount(page, ownerPage);
  await owner.close();

  // The forced setup is only for pending sessions: an active one is sent on.
  await page.goto('/entrar/configurar-2fa');
  await expect(page).toHaveURL(/\/inicio/);

  // Passkeys with a virtual authenticator (Chromium WebAuthn domain).
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto('/conta#seguranca');
  await page.getByRole('link', { name: 'Adicionar passkey' }).click();
  const add = page.getByRole('dialog', { name: 'Adicionar passkey' });
  await add.getByLabel('Nome da passkey').fill('Notebook do consultório');
  await add.getByRole('button', { name: 'Criar passkey' }).click();
  await expect(add).toBeHidden();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  const passkeys = page.getByRole('list', { name: 'Passkeys' });
  await expect(passkeys.getByText('Notebook do consultório')).toBeVisible();

  // Inline rename.
  await passkeys.getByRole('button', { name: 'Renomear a passkey Notebook do consultório' }).click();
  await page.getByLabel('Novo nome da passkey').fill('Notebook da recepção');
  await passkeys.getByRole('button', { name: 'Salvar' }).click();
  await expect(passkeys.getByText('Notebook da recepção')).toBeVisible();

  // Removing the app keeps the passkey; removing the last factor is refused with the API's message.
  await page.locator('#autenticador').getByRole('button', { name: 'Remover' }).click();
  const confirmTotp = page.getByRole('alertdialog', { name: 'Remover o aplicativo autenticador?' });
  await confirmTotp.getByRole('button', { name: 'Remover' }).click();
  await expect(confirmTotp).toBeHidden();
  await expect(page.locator('#autenticador').getByText('Não configurado')).toBeVisible();
  await passkeys.getByRole('button', { name: 'Remover a passkey Notebook da recepção' }).click();
  const confirmPasskey = page.getByRole('alertdialog');
  await confirmPasskey.getByRole('button', { name: 'Remover' }).click();
  await expect(confirmPasskey.getByText('Mantenha ao menos um segundo fator ativo.')).toBeVisible();
  await confirmPasskey.getByRole('button', { name: 'Cancelar' }).click();

  // Set up the authenticator app again from the account (overlay).
  await page.locator('#autenticador').getByRole('link', { name: 'Configurar' }).click();
  const sheet = page.getByRole('dialog', { name: 'Configurar aplicativo autenticador' });
  await sheet.getByRole('button', { name: 'Gerar QR code' }).click();
  const secret = (await sheet.getByLabel('Chave do aplicativo autenticador').innerText()).replace(/\s+/g, '');
  await sheet.getByLabel('Código de 6 dígitos').fill(await freshTotp(secret, account.email));
  await sheet.getByRole('button', { name: 'Confirmar novo aplicativo' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('#autenticador').getByText('Ativo', { exact: true })).toBeVisible();

  // Password reset through the e-mailed link (needs the worker's mail outbox).
  // The end-to-end stack always writes e-mails to the outbox (MAIL_TRANSPORT=file).
  expect(existsSync(MAIL_DIR), `mail outbox ${MAIL_DIR} not found: the e-mailed reset link cannot be followed`).toBe(true);
  const requested = Date.now();
  await page.context().clearCookies();
  await page.goto(`/redefinir-senha?email=${encodeURIComponent(account.email)}`);
  await page.getByRole('button', { name: 'Enviar link' }).click();
  await expect(page.getByText('Verifique seu e-mail')).toBeVisible();
  const mail = await waitForMail(account.email, 'password_reset', requested);
  const link = /https?:\/\/\S+\/redefinir-senha\/[\w-]+/.exec(mail.text)?.[0];
  expect(link).toBeTruthy();
  await page.goto(new URL(link!).pathname);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Criar nova senha');
  const newPassword = `outra frase longa ${unique()}`;
  await page.getByLabel('Nova senha', { exact: true }).fill(newPassword);
  await page.getByLabel('Código', { exact: true }).fill(await freshTotp(secret, account.email));
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page.getByText('Senha redefinida')).toBeVisible();
  await page.getByRole('link', { name: 'Entrar' }).click();
  await signIn(page, account.email, newPassword, secret);
  await expect(page).toHaveURL(/\/inicio/);
});
