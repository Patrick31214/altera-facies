import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/** Ids of the seeded organization and unit, read from the signed-in person's session. */
async function tenant(page: Page, unitName = 'Aurora Centro') {
  const res = await page.request.get('/v1/auth/session');
  expect(res.ok()).toBeTruthy();
  const session = (await res.json()) as {
    memberships: {
      organizationId: string;
      organizationName: string;
      clinics: { id: string; name: string }[];
    }[];
  };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora');
  if (!m) throw new Error('not a member of Clínica Aurora');
  const unit = m.clinics.find((c) => c.name === unitName);
  return { orgId: m.organizationId, clinicId: unit?.id ?? null };
}

/** Headers of a mutation made from the page's context: CSRF (from the af_csrf cookie) and tenant. */
async function mutationHeaders(page: Page, orgId: string, clinicId: string | null) {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '';
  expect(csrf).not.toBe('');
  return {
    'x-csrf-token': decodeURIComponent(csrf),
    'X-Org-Id': orgId,
    ...(clinicId ? { 'X-Clinic-Id': clinicId } : {}),
    'content-type': 'application/json',
  };
}

test.describe('Equipe e permissões', () => {
  test('the owner invites a member with a role, sees the link and the invitation, then revokes it', async ({
    page,
  }) => {
    await signIn(page, DEV.owner);
    await page.goto('/equipe');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Equipe e');

    await page.getByRole('link', { name: 'Convidar' }).click();
    await expect(page).toHaveURL(/\/equipe\/convidar$/);
    const sheet = page.getByRole('dialog', { name: 'Convidar para a equipe' });
    await expect(sheet).toBeVisible();

    const email = `convite-${unique()}@aurora.local`;
    await sheet.getByRole('textbox', { name: /^E-mail/ }).fill(email);
    await sheet.getByRole('textbox', { name: /^Nome/ }).fill('Pessoa Convidada E2E');
    await sheet
      .getByRole('group', { name: 'Unidades', exact: true })
      .getByRole('checkbox', { name: 'Aurora Centro' })
      .check();
    await sheet.getByRole('combobox', { name: 'Função (modelo)' }).click();
    await page.getByRole('option', { name: /^Profissional/ }).click();
    await expect(
      sheet.getByRole('status').filter({ hasText: 'Função “Profissional” aplicada' }),
    ).toBeVisible();
    // The role pre-filled its unit-level permissions in the chosen unit.
    const memberRead = sheet.locator('[data-permission="team.member.read"]');
    await expect(memberRead.getByRole('switch')).toBeChecked();

    await page.getByRole('button', { name: 'Criar convite' }).click();
    const link = sheet.getByTestId('team-invite-link');
    await expect(link).toHaveValue(/\/convite\/[\w-]+$/);
    await page.getByRole('button', { name: 'Concluir' }).click();
    await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
    await expect(page).toHaveURL(/\/equipe$/);

    await page.getByRole('tab', { name: /Convites/ }).click();
    await expect(page).toHaveURL(/tab=convites/);
    const row = page.getByRole('row').filter({ hasText: email });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Profissional');
    await expect(row).toContainText('pendente');

    await row.getByRole('button', { name: `Revogar o convite de ${email}` }).click();
    const confirm = page.getByRole('dialog', { name: 'Revogar o convite?' });
    await confirm.getByRole('button', { name: 'Revogar' }).click();
    await expect(page.getByText('Convite revogado', { exact: true })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(0);

    await page.getByRole('radio', { name: 'Todos' }).click();
    await expect(page).toHaveURL(/inv=all/);
    await expect(page.getByRole('row').filter({ hasText: email })).toContainText('revogado');
  });

  test('a unit manager can only grant what she holds, within the scopes she holds', async ({ page }) => {
    await signIn(page, DEV.unitManager);
    await page.goto('/equipe');
    await page.getByRole('link', { name: /Dr\. Rafael Mendes/ }).click();
    await expect(page).toHaveURL(/\/equipe\/membros\/[0-9a-f-]{36}$/);
    const userId = page.url().split('/').pop() as string;
    const editor = page.getByTestId('grant-editor');
    await expect(editor).toBeVisible();

    // Billing (organization-only) cannot be granted by a unit manager.
    const billing = editor.locator('[data-permission="billing.subscription.read"]');
    await expect(billing.getByRole('switch')).toBeDisabled();
    await expect(billing).toContainText('Você só pode conceder o que possui, nos escopos que possui');
    // Organization-level scope is disabled; the unit she manages is available.
    const memberRead = editor.locator('[data-permission="team.member.read"]');
    await expect(memberRead.getByRole('radio', { name: 'Organização' })).toBeDisabled();
    await expect(memberRead.getByRole('radio', { name: 'Unidades' })).toBeEnabled();
    // Rafael's grants in the other unit are kept and cannot be removed by her.
    await expect(memberRead.getByRole('checkbox', { name: 'Outra unidade' })).toBeDisabled();
    await expect(memberRead.getByRole('switch')).toBeDisabled();

    // The server enforces law 6 even when the UI is bypassed.
    const { orgId, clinicId } = await tenant(page);
    const res = await page.request.post('/v1/team/grants', {
      headers: await mutationHeaders(page, orgId, clinicId),
      data: { userId, permissionKey: 'billing.subscription.read', scopeType: 'organization' },
    });
    expect(res.status()).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('cannot_grant');
  });

  test('a professional gets no invite or grant controls, and the API refuses invitations', async ({
    page,
  }) => {
    await signIn(page, DEV.professional);
    const { orgId, clinicId } = await tenant(page);
    await page.context().addCookies([
      { name: 'af_org', value: orgId, url: 'http://localhost:3000' },
      { name: 'af_clinic', value: clinicId ?? '', url: 'http://localhost:3000' },
    ]);
    await page.goto('/equipe');
    await expect(page.getByRole('table', { name: 'Membros da equipe' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Convidar' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /Convites/ })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /Funções/ })).toHaveCount(0);

    await page.getByRole('link', { name: /Carla Nunes/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Carla Nunes' });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Seu acesso não inclui ver o detalhe das permissões');
    await expect(sheet.getByRole('switch')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Salvar alterações' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remover da equipe' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/equipe$/);

    const res = await page.request.post('/v1/team/invitations', {
      headers: await mutationHeaders(page, orgId, clinicId),
      data: { email: `nao-pode-${unique()}@aurora.local`, clinicIds: clinicId ? [clinicId] : [] },
    });
    expect(res.status()).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('permission_denied');

    // Without a unit selected the professional (who sees the team per unit) gets a compact "sem permissão" state.
    await page.context().addCookies([{ name: 'af_clinic', value: '', url: 'http://localhost:3000' }]);
    await page.goto('/equipe');
    await expect(page.getByTestId('team-denied')).toContainText('Sem permissão para ver a equipe');
    await expect(page.getByRole('link', { name: 'Convidar' })).toHaveCount(0);
  });

  test('closing a member overlay returns to the same URL and scroll position', async ({ page }) => {
    await signIn(page, DEV.owner);
    await page.setViewportSize({ width: 1280, height: 360 });
    await page.goto('/equipe?q=ra');
    const rafael = page.getByRole('link', { name: /Dr\. Rafael Mendes/ });
    await expect(rafael).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const scrollY = await page.evaluate(() => window.scrollY);
    expect(scrollY).toBeGreaterThan(0);

    // A real pointer click where the row is (a locator click could scroll the page first).
    const clickRow = async () => {
      const box = await rafael.boundingBox();
      if (!box) throw new Error('row not visible');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };

    // Escape
    await clickRow();
    await expect(page).toHaveURL(/\/equipe\/membros\//);
    await expect(page.getByRole('dialog', { name: 'Dr. Rafael Mendes' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/equipe\?q=ra$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
    await expect(page.getByRole('searchbox', { name: 'Buscar membros por nome' })).toHaveValue('ra');

    // Browser back
    await clickRow();
    await expect(page.getByRole('dialog', { name: 'Dr. Rafael Mendes' })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/equipe\?q=ra$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  });
});
