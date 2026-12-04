import { DEV, expect, signIn, test, unique, useUnit } from './fixtures';

/**
 * Business AI and Marketing AI, end to end: the insights home shows computed insights with their
 * evidence; the settings save inside their sheet; an audience is built with a live count; a campaign
 * is drafted over the list (nothing sent), submitted, and the review modal shows the cost and blocks
 * confirmation until a permitted person ticks it (or something blocks it). Campaigns are made in
 * Aurora Jardins, the unit reception works in, so reception can read
 * campaigns but never confirm. The public unsubscribe page refuses unknown links. On a 360 px phone
 * no marketing page scrolls sideways.
 */
test.describe.configure({ mode: 'serial' });

const audience = `Toxina vencida ${unique()}`;
const campaign = `Manutenção toxina ${unique()}`;
let campaignUrl = '';

test('the insights home shows computed insights with evidence and the AI cost before any call', async ({
  page,
}) => {
  await signIn(page, DEV.owner);
  await useUnit(page, 'Aurora Centro'); // the unit with the seeded history
  await page.goto('/marketing');
  await expect(page.getByRole('heading', { name: 'Marketing', level: 1 })).toBeVisible();
  const churn = page.locator('article#insight-churn_risk');
  await expect(churn).toBeVisible();
  await expect(churn.getByText('Pacientes que deixaram de vir')).toBeVisible();
  await expect(churn.getByLabel('Evidências').getByText('Em risco')).toBeVisible();
  await expect(page.locator('article#insight-returning_rate')).toBeVisible();
  await expect(page.locator('article#insight-idle_capacity')).toBeVisible();

  // The AI analysis is never requested by itself: the maximum cost appears first, and cancelling spends nothing.
  const ask = page.getByRole('button', { name: /Pedir análise à IA|Nova análise/ });
  await ask.click();
  const cost = page.getByRole('group', { name: 'Custo máximo deste pedido' });
  const unavailable = page.getByText('A IA não está disponível agora.');
  await expect(cost.or(unavailable)).toBeVisible();
  if (await cost.isVisible()) await cost.getByRole('button', { name: 'Cancelar' }).click();

  // A briefing link opens the exact insight.
  await page.goto('/marketing?insight=churn_risk');
  await expect(page.locator('article#insight-churn_risk[data-focus]')).toBeVisible();
});

test('saves the marketing settings in their sheet and returns to the page', async ({ page }) => {
  await signIn(page, DEV.owner);
  await useUnit(page, 'Aurora Jardins');
  await page.goto('/marketing');
  await page.locator('a[href="/marketing/configuracoes"]').first().click();
  await expect(page).toHaveURL(/\/marketing\/configuracoes$/);
  const sheet = page.getByRole('dialog', { name: 'Configurações de marketing' });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Mensagens por minuto').fill('20');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/marketing$/);
});

test('builds an audience with a live count, over the audiences list', async ({ page }) => {
  await signIn(page, DEV.owner);
  await useUnit(page, 'Aurora Jardins');
  await page.goto('/marketing/publicos');
  await expect(page.getByRole('heading', { name: 'Públicos', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Novo público' }).first().click();
  await expect(page).toHaveURL(/\/marketing\/publicos\/novo$/);
  const sheet = page.getByRole('dialog', { name: 'Novo público' });
  await sheet.getByRole('textbox', { name: /^Nome/ }).fill(audience);
  await sheet.getByRole('checkbox', { name: 'toxina' }).click();
  await sheet.getByRole('switch', { name: /Manutenção vencida/ }).click();
  const count = sheet.getByRole('status').filter({ hasText: 'Contagem ao vivo' });
  await expect(count).toContainText(/\d+ pacientes/);
  await expect(count).toContainText(/no WhatsApp/);
  await sheet.getByRole('button', { name: 'Criar público' }).click();
  await expect(page.getByText('Público criado', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/marketing\/publicos$/);
  await expect(page.getByRole('link', { name: new RegExp(audience) })).toBeVisible();
});

test('drafts an e-mail campaign over the list: saving sends nothing, then it is submitted for review', async ({
  page,
}) => {
  await signIn(page, DEV.owner);
  await useUnit(page, 'Aurora Jardins');
  await page.goto('/marketing/campanhas');
  await page.getByRole('link', { name: 'Nova campanha' }).first().click();
  await expect(page).toHaveURL(/\/marketing\/campanhas\/nova$/);
  const sheet = page.getByRole('dialog', { name: 'Nova campanha' });
  await sheet.getByLabel('Nome da campanha').fill(campaign);
  await sheet.getByRole('combobox', { name: 'Público' }).click();
  await page.getByRole('option', { name: new RegExp(audience) }).click();
  await sheet.getByRole('radio', { name: 'E-mail' }).click();
  await sheet.getByLabel('Assunto').fill('{primeiro_nome}, hora da manutenção');
  await sheet
    .getByLabel('Texto do e-mail')
    .fill('Olá {primeiro_nome}! Já faz um tempo desde a sua última sessão. Equipe {clinica}');
  await expect(sheet.getByRole('region', { name: 'Como o paciente vai ler' })).toContainText(
    'Ana, hora da manutenção',
  );
  await expect(sheet.getByText(/Nada é enviado ao salvar/)).toBeVisible();
  await sheet.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByText('Rascunho salvo', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/marketing\/campanhas\/[0-9a-f-]{36}$/);
  campaignUrl = new URL(page.url()).pathname;

  const detail = page.getByRole('dialog', { name: 'Campanha' });
  await expect(detail.getByText('Rascunho', { exact: true })).toBeVisible();
  await detail.getByRole('button', { name: 'Enviar para revisão' }).click();
  await expect(detail.getByText('Em revisão', { exact: true })).toBeVisible();
  await expect(detail.getByRole('link', { name: 'Revisar e confirmar' })).toBeVisible();
});

test('the review shows who receives it, the cost and blocks confirming until ticked (or blocked)', async ({
  page,
}) => {
  expect(campaignUrl, 'needs the campaign from the previous test').not.toBe('');
  await signIn(page, DEV.owner);
  await useUnit(page, 'Aurora Jardins');
  await page.goto(campaignUrl);
  await page.getByRole('link', { name: 'Revisar e confirmar' }).click();
  await expect(page).toHaveURL(/\/revisar$/);
  const modal = page.getByRole('dialog', { name: 'Revisar e confirmar o envio' });
  await expect(modal).toBeVisible();
  await expect(modal.getByText('Pacientes no público')).toBeVisible();
  await expect(modal.getByText('Vão receber')).toBeVisible();
  await expect(modal.getByRole('group', { name: 'Custo estimado' })).toBeVisible();
  const confirm = modal.getByRole('button', { name: 'Confirmar envio' });
  // Nothing goes out by itself: the button stays disabled until the person ticks the confirmation.
  await expect(confirm).toBeDisabled();
  const blockers = modal.getByRole('list', { name: 'O que impede o envio' });
  if (await blockers.isVisible()) {
    await expect(modal.getByRole('checkbox')).toBeDisabled();
  } else {
    await modal.getByRole('checkbox').click();
    await expect(confirm).toBeEnabled();
  }
  // Cancelling returns to the campaign, still in review.
  await modal.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page).toHaveURL(new RegExp(`${campaignUrl}$`));
});

test('reception reads campaigns but cannot confirm or stop them', async ({ page }) => {
  expect(campaignUrl, 'needs the campaign from the previous tests').not.toBe('');
  await signIn(page, DEV.reception);
  await page.goto('/marketing/campanhas');
  await expect(page.getByRole('heading', { name: 'Campanhas', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Nova campanha' })).toHaveCount(0);
  await page.goto(campaignUrl);
  const detail = page.getByRole('dialog', { name: 'Campanha' });
  await expect(detail.getByText(campaign)).toBeVisible();
  await expect(detail.getByRole('link', { name: 'Revisar e confirmar' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Interromper campanha' })).toHaveCount(0);
});

test('the patient record opens the patient’s marketing preferences over the record', async ({ page }) => {
  await signIn(page, DEV.owner);
  const { orgId, clinicId } = await useUnit(page, 'Aurora Centro');
  const found = (await (await page.request.get('/v1/patients?q=Helena', { headers: { 'x-org-id': orgId, 'x-clinic-id': clinicId } })).json()) as { items: { id: string }[] };
  const id = found.items[0]!.id;
  await page.goto(`/pacientes/${id}`);
  await page.locator(`main a[href="/marketing/preferencias/${id}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/marketing/preferencias/${id}$`));
  await expect(page.getByRole('dialog', { name: 'Preferências de marketing' })).toBeVisible();
});

test('the public unsubscribe page refuses unknown links', async ({ page }) => {
  const res = await page.goto(`/descadastro/${'A'.repeat(43)}`);
  expect(res?.status()).toBe(404);
});

test.describe('on a 360 px phone', () => {
  test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

  test('no marketing page scrolls sideways', async ({ page }) => {
    await signIn(page, DEV.owner);
    await useUnit(page, 'Aurora Jardins');
    for (const path of [
      '/marketing',
      '/marketing/campanhas',
      '/marketing/publicos',
      '/marketing/publicos/novo',
      '/marketing/campanhas/nova',
    ]) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const { scroll, vw } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        vw: document.documentElement.clientWidth,
      }));
      expect(scroll, `${path} scrolls sideways`).toBeLessThanOrEqual(vw);
    }
  });
});
