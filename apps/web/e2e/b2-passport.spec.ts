import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Beauty Passport in the clinic, end to end: the record's Passaporte tab (history with lots),
 * a staff share link (patient's consent recorded at the clinic, reason required) created in a
 * sheet with its own URL, the public page opened without signing in (noindex, no-store), the
 * opening counted on the link, and the revocation (reason) after which the public page says so.
 * Reception holds no Passport permission: the tab says so and the server refuses.
 */
test.describe.configure({ mode: 'serial' });

async function tenantHeaders(page: Page) {
  const res = await page.request.get('/v1/auth/session');
  expect(res.ok()).toBeTruthy();
  const session = (await res.json()) as {
    memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[];
  };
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

const patientName = `Helena Passaporte ${unique()}`;
let patientId = '';
let publicPath = '';

test('the Passaporte tab shows the history and a staff link is created over the record', async ({ page }) => {
  await signIn(page, DEV.owner);
  const headers = await tenantHeaders(page);
  const created = await page.request.post('/v1/patients', { headers, data: { fullName: patientName, birthDate: '1988-02-14' } });
  expect(created.ok()).toBeTruthy();
  patientId = ((await created.json()) as { id: string }).id;

  await page.goto(`/pacientes/${patientId}?aba=passaporte`);
  await expect(page.getByText(/^ID AF-/).first()).toBeVisible();
  await expect(page.getByText('Histórico com lotes')).toBeVisible();
  await expect(page.getByText('Nenhum link criado.')).toBeVisible();
  await expect(page.getByText('Sem autorização de compartilhamento do paciente')).toBeVisible();

  // ── Create: the sheet has its own URL; the patient's consent comes first ──
  await page.getByRole('link', { name: 'Criar link' }).click();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}/passaporte/novo`));
  const sheet = page.getByRole('dialog', { name: 'Criar link do Passport' });
  await expect(sheet.getByRole('heading', { name: 'Autorização do paciente' })).toBeVisible();
  await sheet.getByRole('button', { name: 'O paciente autorizou: registrar' }).click();
  await expect(page.getByText('Autorização registrada').first()).toBeVisible();

  await sheet.getByLabel('Destinatário (opcional)').fill('Dr. Paulo, cirurgião');
  // The reason is required (it is recorded and the patient sees it).
  await sheet.getByRole('button', { name: 'Criar link' }).click();
  await expect(sheet.getByText('Informe o motivo (pelo menos 5 caracteres).')).toBeVisible();
  await sheet.getByLabel('Motivo').fill('Paciente pediu na recepção para levar à consulta');
  await sheet.getByRole('button', { name: 'Criar link' }).click();

  await expect(sheet.getByText('Link criado: entregue ao destinatário')).toBeVisible();
  await expect(sheet.getByRole('img', { name: 'QR code do link' })).toBeVisible();
  const url = await sheet.getByRole('textbox', { name: 'Copiar link' }).inputValue();
  expect(url).toMatch(/\/p\/[A-Za-z0-9_-]{43}$/);
  publicPath = new URL(url).pathname;
  await sheet.getByRole('button', { name: 'Concluir' }).click();

  // Closing returns to the record's Passaporte tab, with the new link and its creator.
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}\\?aba=passaporte`));
  await expect(page.getByText('Link criado', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Dr. Paulo, cirurgião')).toBeVisible();
  await expect(page.getByText(/Criado por /)).toBeVisible();
  await expect(page.getByText('Aberturas: 0')).toBeVisible();
});

test('the public page opens without sign-in, is not indexed or stored, and counts the opening', async ({ browser, page }) => {
  expect(publicPath, 'needs the link from the previous test').not.toBe('');
  const visitor = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'pt-BR' });
  const other = await visitor.newPage();
  const response = await other.goto(`${process.env.PORTAL_URL ?? 'http://localhost:3002'}${publicPath}`);
  expect(response?.status()).toBe(200);
  expect(response?.headers()['cache-control']).toContain('no-store');
  expect(response?.headers()['x-robots-tag']).toContain('noindex');
  expect(response?.headers()['content-security-policy']).toContain("default-src 'none'");
  await expect(other.getByText('Para Dr. Paulo, cirurgião')).toBeVisible();
  await other.getByRole('button', { name: 'Ver o passaporte' }).click();
  await expect(other.getByText(patientName)).toBeVisible();
  await visitor.close();

  await signIn(page, DEV.owner);
  await tenantHeaders(page);
  await page.goto(`/pacientes/${patientId}?aba=passaporte`);
  await expect(page.getByText('Aberturas: 1')).toBeVisible();
});

test('reception holds no Passport permission: the tab says so and the API refuses', async ({ page }) => {
  expect(patientId, 'needs the patient from the first test').not.toBe('');
  await signIn(page, DEV.reception);
  const headers = await tenantHeaders(page);
  await page.goto(`/pacientes/${patientId}?aba=passaporte`);
  await expect(page.getByText('Você não tem acesso ao Passport deste paciente.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Criar link' })).toHaveCount(0);
  const denied = await page.request.get(`/v1/patients/${patientId}/passport`, { headers });
  expect(denied.status()).toBe(403);
});

test('revoking needs a reason; the public page then says the link was ended', async ({ browser, page }) => {
  expect(publicPath, 'needs the link from the first test').not.toBe('');
  await signIn(page, DEV.owner);
  await tenantHeaders(page);
  await page.goto(`/pacientes/${patientId}?aba=passaporte`);
  await page.getByRole('button', { name: 'Revogar' }).first().click();
  const confirm = page.getByRole('alertdialog', { name: 'Revogar este link do Passport?' });
  await confirm.getByLabel('Motivo').fill('Consulta já realizada');
  await confirm.getByRole('button', { name: 'Revogar' }).click();
  await expect(page.getByText('Link revogado').first()).toBeVisible();
  await expect(page.getByText('Nenhum link criado.')).toBeVisible();
  await page.getByText('Mostrar também expirados e revogados').click();
  await expect(page.getByText(/Revogado .* pela equipe · Motivo: Consulta já realizada/)).toBeVisible();

  const visitor = await browser.newContext();
  const other = await visitor.newPage();
  const response = await other.goto(`${process.env.PORTAL_URL ?? 'http://localhost:3002'}${publicPath}`);
  expect(response?.status()).toBe(410);
  await expect(other.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(other.getByText(patientName)).toHaveCount(0);
  await visitor.close();
});
