import { acceptInvitation, codeFor, expect, invitedPatient, staffSession, test, unique, type Staff } from './fixtures';

/**
 * "Meu plano" (tab 20), "Documentos" and "Pagamentos": the clinic sends a Beauty Plan to the
 * portal; the patient reads it, approves and signs it inside the portal (code by e-mail, the
 * signature's evidence), chooses how to pay; the signed plan then appears in "Documentos" and the
 * charge in "Pagamentos". Every item opens over its list with its own URL, and closing returns to
 * the list. Runs on a phone (bottom tabs) and on a desktop (side nav).
 *
 * Needs the `module.beauty_plan` entitlement on the clinic's subscription and the platform seal;
 * without them the plan cannot be sent and the test is skipped with the reason. Paying needs a
 * receiving account; without one the patient sees why and the payment part is skipped.
 */
let staff: Staff;

test.beforeAll(async () => {
  staff = await staffSession();
});

test.afterAll(async () => {
  await staff.dispose();
});

test('empty sections say what will appear there, never "Em breve"', async ({ page }) => {
  const { email, invitePath } = await invitedPatient(staff, 'Lívia');
  await acceptInvitation(page, invitePath, email);

  await page.goto('/plano');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meu plano');
  await expect(page.getByText(/Nenhum plano por enquanto/)).toBeVisible();
  await page.goto('/documentos');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Documentos');
  await expect(page.getByText('Nenhum documento por enquanto.').first()).toBeVisible();
  await page.goto('/pagamentos');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pagamentos');
  await expect(page.getByText('Nenhum pagamento por enquanto.').first()).toBeVisible();
  await expect(page.getByText('Em breve')).toHaveCount(0);
});

test('a plan sent to the portal: read, approve and sign, pay; then documents and payments', async ({ page }) => {
  const { email, invitePath, patientId } = await invitedPatient(staff, 'Helena');
  await staff.post(`/patients/${patientId}/consents`, { purpose: 'messaging', textVersion: '2026-11' });
  const title = `Harmonização natural ${unique()}`;
  const plan = (await staff.post('/beauty-plans', {
    patientId,
    title,
    intro: 'Um plano gradual, respeitando a sua expressão.',
    goals: [{ title: 'Suavizar linhas de expressão' }],
    items: [
      { title: 'Toxina botulínica — terço superior', regionIds: ['forehead', 'glabella'], sessions: 1, priceCents: 300_000 },
      { title: 'Preenchimento labial', regionIds: ['lips'], sessions: 2, priceCents: 185_000 },
    ],
    payment: { methods: ['pix', 'boleto', 'card'], maxInstallments: 10, cashDiscountBps: 500, allowPerStep: true },
  })) as { id: string };
  const send = await staff.api.post(`/v1/beauty-plans/${plan.id}/send`, {
    headers: await (async () => {
      const { cookies } = await staff.api.storageState();
      const csrf = cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '';
      return { 'x-csrf-token': decodeURIComponent(csrf), 'x-org-id': staff.orgId, 'x-clinic-id': staff.clinicId };
    })(),
    data: { channel: 'portal' },
  });
  test.skip(!send.ok(), `the plan could not be sent (entitlement or platform seal): ${await send.text()}`);

  await acceptInvitation(page, invitePath, email);

  // ── Home: the plan waiting for approval, straight to it ──
  await expect(page.getByText('Seu plano de beleza está pronto').first()).toBeVisible();
  await page.getByRole('link', { name: /Seu plano de beleza está pronto/ }).click();
  await expect(page).toHaveURL(new RegExp(`/plano\\?plano=${plan.id}`));
  const sheet = page.getByRole('dialog', { name: 'Plano de beleza' });
  await expect(sheet.getByText('plano de beleza.')).toBeVisible();
  await expect(sheet.getByText('Toxina botulínica — terço superior')).toBeVisible();
  await expect(sheet.getByText('simulação ilustrativa').first()).toBeVisible();
  await expect(sheet.getByText('R$ 4.850,00').first()).toBeVisible();

  // ── Approve and sign inside the portal (over the plan, its own URL) ──
  await sheet.getByRole('button', { name: 'Aprovar e assinar' }).click();
  await expect(page).toHaveURL(/assinar=/);
  const signing = page.getByRole('dialog', { name: 'Aprovar e assinar o plano' });
  const emailChoice = signing.getByRole('radio', { name: /E-mail/ });
  if (await emailChoice.isVisible()) await emailChoice.click();
  const asked = Date.now();
  await signing.getByRole('button', { name: 'Enviar código' }).click();
  await signing.getByLabel('Código de 6 dígitos').fill(await codeFor(email, asked));
  await signing.getByRole('button', { name: 'Confirmar código' }).click();
  await expect(signing.getByRole('button', { name: 'Assinar', exact: true })).toBeDisabled();
  await signing.getByRole('checkbox').check();
  await signing.getByRole('button', { name: 'Assinar', exact: true }).click();
  await expect(page.getByText('Plano aprovado e assinado').first()).toBeVisible();
  await expect(page).not.toHaveURL(/assinar=/);
  await expect(sheet.getByText(/Versão 1 aprovada e assinada por você/)).toBeVisible();

  // ── Pay: the patient picks how ──
  await sheet.getByRole('radio', { name: /À vista/ }).click();
  await sheet.getByRole('button', { name: 'Continuar para o pagamento' }).click();
  const charged = await Promise.race([
    sheet.getByRole('link', { name: 'Pagar' }).first().waitFor().then(() => true),
    // Without a receiving account the patient is told plainly; no charge is created.
    page.getByText('A clínica ainda não oferece pagamento on-line.', { exact: false }).first().waitFor().then(() => false),
  ]);

  // Closing returns to the list where it was.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/plano$/);
  await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible();

  // ── Documentos: the signed plan, with its download ──
  await page.goto('/documentos');
  const doc = page.getByRole('button', { name: new RegExp(`Beauty Plan: ${title}`) });
  await expect(doc).toContainText('Assinado');
  await doc.click();
  await expect(page).toHaveURL(/documento=/);
  const docSheet = page.getByRole('dialog', { name: `Beauty Plan: ${title}` });
  await expect(docSheet.getByText('Contrato')).toBeVisible();
  await expect(docSheet.getByRole('button', { name: 'Baixar a cópia assinada' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/documentos$/);

  // ── Pagamentos: the open charge first, straight to its payment page ──
  test.skip(!charged, 'no receiving account configured for the clinic: the patient was told why');
  await page.goto('/pagamentos');
  await expect(page.getByText(/1 pagamento\(s\) em aberto/)).toBeVisible();
  const charge = page.getByRole('button', { name: /Pagar/ }).first();
  await charge.click();
  await expect(page).toHaveURL(/cobranca=/);
  await expect(page.getByRole('link', { name: 'Pagar' })).toHaveAttribute('href', /\/pagar\/[\w-]+$/);
  await page.getByRole('link', { name: 'Ver o plano' }).click();
  await expect(page).toHaveURL(new RegExp(`/plano\\?plano=${plan.id}`));
});
