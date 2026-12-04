import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Beauty Plan (screen 5), end to end: the clinic creates a plan from the patient record header
 * (editor sheet with its own URL), previews exactly what the patient sees, sends it by e-mail;
 * the patient opens the personal link on a phone (code by e-mail), reads the plan with the
 * "simulação ilustrativa" label, approves and signs, and chooses how to pay; the clinic then sees
 * the status, the timeline and the version; a second plan is archived and restored (soft delete).
 *
 * Needs the `module.beauty_plan` entitlement on the clinic's subscription and the platform seal
 * (the acceptance is an e-signed document). Without them the clinic sees the clear refusal and
 * the patient part is skipped. Paying needs a receiving account; without one the patient sees why.
 */
test.describe.configure({ mode: 'serial' });

const MAIL_DIR = process.env.MAIL_OUTBOX_DIR ?? fileURLToPath(new URL('../../../.tmp/mail/', import.meta.url));

interface Mail {
  to: string;
  subject: string;
  text: string;
  kind: string;
}

async function waitForMail(to: string, kind: string, after: number, match: RegExp): Promise<Mail> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (existsSync(MAIL_DIR)) {
      const names = readdirSync(MAIL_DIR)
        .filter((n) => n.endsWith('.json') && Number.parseInt(n, 10) >= after - 1_000)
        .sort()
        .reverse();
      for (const name of names) {
        const mail = JSON.parse(readFileSync(join(MAIL_DIR, name), 'utf8')) as Mail;
        if (mail.kind === kind && mail.to.toLowerCase() === to.toLowerCase() && match.test(mail.text)) return mail;
      }
    }
    if (Date.now() > deadline) throw new Error(`no ${kind} e-mail for ${to} in ${MAIL_DIR}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function tenantHeaders(page: Page) {
  const res = await page.request.get('/v1/auth/session');
  expect(res.ok()).toBeTruthy();
  const session = (await res.json()) as { memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[] };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  // Aurora Centro when the user works there; reception works only in Aurora Jardins (dev seed).
  const clinicId = (m.clinics.find((c) => c.name === 'Aurora Centro') ?? m.clinics[0]!).id;
  const url = new URL(page.url());
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: url.hostname, path: '/' },
  ]);
  const csrf = (await page.context().cookies()).find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(csrf), 'x-org-id': m.organizationId, 'x-clinic-id': clinicId, 'content-type': 'application/json' };
}

const email = `paciente.plano.${unique()}@example.com`;
const firstName = 'Helena';
const planTitle = `Harmonização natural ${unique()}`;
let patientId = '';
let planPath = '';
let sent = false;

test('creates a plan from the record header, previews it as the patient and sends it by e-mail', async ({ page }) => {
  await signIn(page, DEV.owner);
  const headers = await tenantHeaders(page);
  const created = await page.request.post('/v1/patients', {
    headers,
    data: { fullName: `${firstName} Plano ${unique()}`, birthDate: '1990-03-14', contacts: [{ kind: 'email', value: email, isPrimary: true }] },
  });
  expect(created.ok()).toBeTruthy();
  patientId = ((await created.json()) as { id: string }).id;
  // The patient agreed to be contacted (law 17): sending respects it.
  const consent = await page.request.post(`/v1/patients/${patientId}/consents`, { headers, data: { purpose: 'messaging', textVersion: '2026-11' } });
  expect(consent.ok()).toBeTruthy();

  await page.goto(`/pacientes/${patientId}`);
  await expect(page.getByText('Nenhum plano para este paciente.')).toBeVisible();
  await page.getByRole('link', { name: 'Beauty Plan', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}/planos/novo$`));
  const editor = page.getByRole('dialog', { name: 'Novo Beauty Plan' });
  await expect(editor).toBeVisible();

  // Saving an empty plan shows what is missing, at the field.
  await editor.getByRole('button', { name: 'Criar plano' }).click();
  await expect(editor.getByText('Obrigatório').first()).toBeVisible();

  await editor.getByLabel('Título do plano').fill(planTitle);
  await editor.getByLabel('Apresentação').fill('Um plano gradual, respeitando a sua expressão.');
  await editor.getByRole('button', { name: 'Adicionar objetivo' }).click();
  await editor.getByLabel('Objetivo 1').fill('Suavizar linhas de expressão');
  await editor.getByLabel(/^Etapa \(obrigatório\)$/).first().fill('Toxina botulínica — terço superior');
  await editor.getByRole('button', { name: 'testa', exact: true }).first().click();
  await editor.getByRole('button', { name: 'glabela', exact: true }).first().click();
  await editor.getByLabel('Valor').first().fill('3.000,00');
  await editor.getByRole('button', { name: 'Adicionar etapa' }).click();
  await editor.getByLabel(/^Etapa \(obrigatório\)$/).nth(1).fill('Preenchimento labial');
  await editor.getByRole('button', { name: 'lábios', exact: true }).nth(1).click();
  await editor.getByLabel('Sessões').nth(1).fill('2');
  await editor.getByLabel('Valor').nth(1).fill('1.850,00');
  await expect(editor.getByText('R$ 4.850,00').first()).toBeVisible();
  await editor.getByRole('button', { name: 'Criar plano' }).click();

  // The new plan opens in place of the editor.
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}/planos/[0-9a-f-]{36}$`));
  planPath = new URL(page.url()).pathname;
  const sheet = page.getByRole('dialog', { name: 'Beauty Plan' });
  await expect(sheet.getByText(planTitle).first()).toBeVisible();
  await expect(sheet.getByText('Rascunho').first()).toBeVisible();

  // The preview is exactly the patient's view, with the clinic's identity and the label (law 18).
  await sheet.getByRole('link', { name: 'Ver como o paciente' }).click();
  await expect(page).toHaveURL(new RegExp(`${planPath}/previa`));
  const preview = page.getByRole('dialog', { name: 'Como o paciente vê' });
  await expect(preview.getByText('plano de beleza.')).toBeVisible();
  await expect(preview.getByText('simulação ilustrativa').first()).toBeVisible();
  await expect(preview.getByText('R$ 4.850,00').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`${planPath}$`));

  await sheet.getByRole('button', { name: 'Enviar ao paciente' }).click();
  const modal = page.getByRole('dialog', { name: 'Enviar o plano ao paciente' });
  await modal.getByRole('radio', { name: /E-mail/ }).click();
  await modal.getByRole('button', { name: 'Enviar ao paciente' }).click();
  const outcome = await Promise.race([
    page.getByText('Plano enviado').first().waitFor().then(() => 'sent' as const),
    modal.getByText(/não está incluído no plano da clínica|assinatura eletrônica não está configurada/).waitFor().then(() => 'refused' as const),
  ]);
  if (outcome === 'refused') return; // Never a fake send: the clinic sees why.
  sent = true;
  await expect(sheet.getByText('Enviado').first()).toBeVisible();
  await expect(sheet.getByText('Linha do tempo')).toBeVisible();

  // Closing returns to the record, where the plan is listed.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}$`));
  await expect(page.getByRole('link', { name: new RegExp(planTitle) })).toBeVisible();
});

test('the patient opens the link on a phone, approves and signs, and chooses how to pay', async ({ browser }) => {
  test.skip(!sent, 'needs the plan sent by the previous test (entitlement and platform seal configured)');
  const linkMail = await waitForMail(email, 'notification', Date.now() - 120_000, /\/plano\//);
  const url = new URL(/https?:\/\/\S+\/plano\/[\w-]{43}/.exec(linkMail.text)![0]);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'pt-BR' });
  const page = await phone.newPage();
  await page.goto(url.pathname);
  // Nothing clinical before the code.
  await expect(page.getByText('Para proteger seus dados de saúde', { exact: false })).toBeVisible();
  await expect(page.getByText('Toxina botulínica')).toHaveCount(0);

  const emailChoice = page.getByRole('radio', { name: /E-mail/ });
  if (await emailChoice.isVisible()) await emailChoice.click();
  const asked = Date.now();
  await page.getByRole('button', { name: 'Enviar código' }).click();
  const codeMail = await waitForMail(email, 'security_notice', asked, /\d{6}/);
  await page.getByLabel('Código de 6 dígitos').fill(/(\d{6})/.exec(codeMail.text)![1]!);
  await page.getByRole('button', { name: 'Abrir meu plano' }).click();

  await expect(page.getByText(firstName, { exact: false }).first()).toBeVisible();
  await expect(page.getByText('plano de beleza.')).toBeVisible();
  await expect(page.getByText('Toxina botulínica — terço superior')).toBeVisible();
  await expect(page.getByText('simulação ilustrativa').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprovar e assinar' })).toBeDisabled();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Aprovar e assinar' }).click();
  await expect(page.getByText(/Plano aprovado e assinado em/)).toBeVisible();

  // Paying: the patient picks the option; the charge is a payment link (Build 4).
  await expect(page.getByText('Como você prefere pagar?')).toBeVisible();
  await page.getByRole('radio', { name: /À vista/ }).click();
  await page.getByRole('button', { name: 'Continuar para o pagamento' }).click();
  const paid = await Promise.race([
    page.getByRole('link', { name: 'Pagar' }).first().waitFor().then(() => true),
    // Without a receiving account the patient is told plainly; no charge is created.
    page.getByText('A clínica ainda não oferece pagamento on-line.', { exact: false }).waitFor().then(() => false),
  ]);
  if (paid) await expect(page.getByRole('link', { name: 'Pagar' }).first()).toHaveAttribute('href', /\/pagar\/[\w-]+$/);

  // The link is single use for signing: opening it again goes straight to the payment.
  await page.goto(url.pathname);
  await expect(page.getByText(/Plano aprovado e assinado em/)).toBeVisible();
  await phone.close();
});

test('the clinic sees the approval in the plan, its timeline and the module page', async ({ page }) => {
  test.skip(!sent || !planPath, 'needs the plan approved in the previous test');
  await signIn(page, DEV.owner);
  await tenantHeaders(page);
  await page.goto(planPath);
  const sheet = page.getByRole('dialog', { name: 'Beauty Plan' });
  await expect(sheet.getByText('Aprovado').first()).toBeVisible();
  await expect(sheet.getByText(/aprovad[ao] e assinad[ao] pelo paciente/i).first()).toBeVisible();
  await expect(sheet.getByText('Versões enviadas')).toBeVisible();
  await expect(sheet.getByText('versão 1').first()).toBeVisible();

  await page.goto('/beauty-plans?status=accepted');
  await expect(page.getByRole('heading', { name: 'Beauty Plans', level: 1 })).toBeVisible();
  await expect(page.getByText(planTitle).first()).toBeVisible();
});

test('a draft is archived with a reason and restored (nothing is deleted)', async ({ page }) => {
  test.skip(!patientId, 'needs the patient from the first test');
  await signIn(page, DEV.owner);
  const headers = await tenantHeaders(page);
  const title = `Rascunho para arquivar ${unique()}`;
  const draft = await page.request.post('/v1/beauty-plans', {
    headers,
    data: { patientId, title, goals: [], items: [{ title: 'Bioestimulador', regionIds: ['malar'], sessions: 1, priceCents: 250_000 }], payment: { methods: ['pix'], maxInstallments: 1, cashDiscountBps: 0, allowPerStep: false } },
  });
  expect(draft.ok(), await draft.text()).toBeTruthy();
  const id = ((await draft.json()) as { id: string }).id;

  await page.goto(`/pacientes/${patientId}/planos/${id}`);
  const sheet = page.getByRole('dialog', { name: 'Beauty Plan' });
  await sheet.getByRole('button', { name: 'Arquivar' }).click();
  const confirm = page.getByRole('dialog', { name: 'Arquivar o plano?' });
  await confirm.getByLabel('Motivo').fill('Criado por engano');
  await confirm.getByRole('button', { name: 'Arquivar' }).click();
  await expect(page.getByText('Plano arquivado').first()).toBeVisible();
  await expect(sheet.getByText('Arquivado: Criado por engano')).toBeVisible();

  await sheet.getByRole('button', { name: 'Restaurar' }).click();
  await expect(page.getByText('Plano restaurado').first()).toBeVisible();
  await expect(sheet.getByText('Rascunho').first()).toBeVisible();
});

test('an unknown plan link says so without revealing anything', async ({ page }) => {
  await page.goto(`/plano/${'A'.repeat(43)}`);
  await expect(page.getByText(/Link inválido|não é mais válido/)).toBeVisible();
});
