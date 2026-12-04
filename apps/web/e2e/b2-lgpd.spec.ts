import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Privacy requests (LGPD) in the clinic, end to end:
 * - reception (Aurora Jardins in the dev seed) registers a correction the patient asked for at the
 *   desk (from the record's privacy card, in a sheet with its own URL) but cannot decide it;
 * - the owner finds it in the /privacidade queue (filters in the URL), takes it, accepts it applying
 *   only the changed name (before and after recorded), and the record shows the new name;
 * - the unit manager (Aurora Centro) rejects a deletion request of a patient of the unit with a
 *   legal basis (nothing is erased);
 * - the owner sets the data protection officer shown to patients in the portal.
 */
test.describe.configure({ mode: 'serial' });

async function tenantHeaders(page: Page, unit = 'Aurora Centro') {
  const res = await page.request.get('/v1/auth/session');
  expect(res.ok()).toBeTruthy();
  const session = (await res.json()) as {
    memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[];
  };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinicId = m.clinics.find((c) => c.name === unit)!.id;
  const url = new URL(page.url());
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: url.hostname, path: '/' },
  ]);
  const csrf = (await page.context().cookies()).find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(csrf), 'x-org-id': m.organizationId, 'x-clinic-id': clinicId, 'content-type': 'application/json' };
}

const tag = unique();
const patientName = `Joana Privacidade ${tag}`;
const correctedName = `Joana Privacidade Lima ${tag}`;
let patientId = '';
let requestPath = '';

test('reception registers a correction from the patient record but cannot decide it', async ({ page }) => {
  // The patient belongs to Aurora Jardins, the unit where reception works.
  await signIn(page, DEV.owner);
  const headers = await tenantHeaders(page, 'Aurora Jardins');
  const created = await page.request.post('/v1/patients', { headers, data: { fullName: patientName, birthDate: '1992-09-03' } });
  expect(created.ok()).toBeTruthy();
  patientId = ((await created.json()) as { id: string }).id;
  await page.context().clearCookies();

  await signIn(page, DEV.reception);
  await tenantHeaders(page, 'Aurora Jardins');
  await page.goto(`/pacientes/${patientId}`);
  await expect(page.getByText('Nenhum pedido de privacidade.')).toBeVisible();
  await page.getByRole('link', { name: 'Registrar pedido' }).click();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}/privacidade/novo`));
  const sheet = page.getByRole('dialog', { name: 'Registrar pedido de privacidade' });
  await sheet.getByRole('radio', { name: /Correção/ }).click();
  // The section, the details and how it arrived are required for a correction.
  await sheet.getByRole('button', { name: 'Registrar pedido' }).click();
  await expect(sheet.getByText('Escolha o que corrigir.')).toBeVisible();
  await sheet.getByRole('combobox', { name: 'O que corrigir' }).click();
  await page.getByRole('option', { name: 'Identificação' }).click();
  await sheet.getByLabel('O que o paciente pediu').fill(`O sobrenome está incompleto: o certo é ${correctedName}.`);
  await sheet.getByLabel('Como o pedido chegou').fill('Pedido na recepção, por escrito');
  await sheet.getByRole('button', { name: 'Registrar pedido' }).click();

  // Saved: the sheet closes back to the record, which lists the request with its deadline.
  await expect(page.getByText('Pedido registrado').first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}$`));
  const row = page.getByRole('link', { name: /Correção · Identificação/ });
  await expect(row).toContainText('Recebido');
  await expect(row).toContainText(/No prazo|Vence/);

  // Reception follows it but cannot decide.
  await row.click();
  await expect(page).toHaveURL(/\/privacidade\/pedidos\/[0-9a-f-]{36}$/);
  requestPath = new URL(page.url()).pathname;
  const detail = page.getByRole('dialog', { name: 'Pedidos de privacidade' });
  await expect(detail.getByText('Motivo do registro: Pedido na recepção, por escrito')).toBeVisible();
  await expect(detail.getByText('Você pode acompanhar este pedido, mas não decidir.')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Aceitar' })).toHaveCount(0);
  // Closing returns to the record.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}$`));
});

test('the owner takes the request from the queue and applies the correction', async ({ page }) => {
  expect(requestPath, 'needs the request from the previous test').not.toBe('');
  await signIn(page, DEV.owner);
  await tenantHeaders(page, 'Aurora Jardins');
  await page.getByRole('link', { name: 'Privacidade (LGPD)' }).click();
  await expect(page).toHaveURL(/\/privacidade$/);
  await expect(page.getByRole('heading', { name: 'Pedidos de privacidade', level: 1 })).toBeVisible();

  // Filters live in the URL.
  await page.getByRole('combobox', { name: 'Tipo' }).click();
  await page.getByRole('option', { name: 'Correção' }).click();
  await expect(page).toHaveURL(/[?&]tipo=correction/);
  const row = page.getByRole('link', { name: new RegExp(patientName) });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(new RegExp(`${requestPath}\\?tipo=correction`));

  const detail = page.getByRole('dialog', { name: 'Pedidos de privacidade' });
  await detail.getByRole('button', { name: 'Assumir' }).click();
  await expect(page.getByText('Responsável atualizado').first()).toBeVisible();

  await detail.getByRole('button', { name: 'Aceitar' }).click();
  await expect(detail.getByRole('heading', { name: 'Aceitar e aplicar' })).toBeVisible();
  await expect(detail.getByLabel('Nome completo')).toHaveValue(patientName);
  await detail.getByLabel('Nome completo').fill(correctedName);
  await detail.getByLabel('Resposta ao paciente').fill('Corrigimos o seu nome no cadastro.');
  await detail.getByRole('button', { name: 'Aceitar' }).click();

  // Saved: the sheet closes back to the filtered queue.
  await expect(page.getByText('Pedido aceito').first()).toBeVisible();
  await expect(page).toHaveURL(/\/privacidade\?tipo=correction$/);

  // The decision, with before and after, stays on the request.
  await page.goto(requestPath);
  const done = page.getByRole('dialog', { name: 'Pedidos de privacidade' });
  await expect(done.getByText('Concluído').first()).toBeVisible();
  await expect(done.getByText('Corrigimos o seu nome no cadastro.')).toBeVisible();
  const applied = done.getByRole('table', { name: 'Alterações aplicadas' });
  await expect(applied).toContainText(patientName);
  await expect(applied).toContainText(correctedName);

  await page.goto(`/pacientes/${patientId}`);
  await expect(page.getByText(correctedName).first()).toBeVisible();
});

test('the unit manager rejects a deletion request with a legal basis; nothing is erased', async ({ page }) => {
  await signIn(page, DEV.unitManager);
  const headers = await tenantHeaders(page);
  const patient = await page.request.post('/v1/patients', { headers, data: { fullName: `Paulo Exclusão ${tag}`, birthDate: '1985-04-12' } });
  expect(patient.ok()).toBeTruthy();
  const centroPatientId = ((await patient.json()) as { id: string }).id;
  const created = await page.request.post(`/v1/patients/${centroPatientId}/lgpd/requests`, {
    headers,
    data: { kind: 'deletion', details: 'Quero que apaguem todos os meus dados.', reason: 'Pedido por e-mail' },
  });
  expect(created.ok()).toBeTruthy();
  const id = ((await created.json()) as { id: string }).id;

  await page.goto(`/privacidade/pedidos/${id}`);
  const detail = page.getByRole('dialog', { name: 'Pedidos de privacidade' });
  await detail.getByRole('button', { name: 'Recusar' }).click();
  await detail.getByRole('button', { name: 'Recusar' }).click();
  await expect(detail.getByText('Escolha a base legal.')).toBeVisible();
  await detail.getByRole('combobox', { name: 'Base legal' }).click();
  await page.getByRole('option', { name: 'Guarda obrigatória por lei (prontuário)' }).click();
  await detail.getByLabel('Resposta ao paciente').fill('O prontuário precisa ser guardado por 20 anos (CFM).');
  await detail.getByRole('button', { name: 'Recusar' }).click();
  await expect(page.getByText('Pedido recusado').first()).toBeVisible();
  await expect(page).toHaveURL(/\/privacidade$/);

  // The patient is still there, unchanged.
  const after = await page.request.get(`/v1/patients/${centroPatientId}`, { headers });
  expect(after.ok()).toBeTruthy();
  expect(((await after.json()) as { archived: boolean }).archived).toBe(false);
});

test('the owner sets the data protection officer shown to patients', async ({ page }) => {
  await signIn(page, DEV.owner);
  await tenantHeaders(page);
  await page.goto('/privacidade');
  await page.getByRole('link', { name: 'Configurações' }).click();
  await expect(page).toHaveURL(/\/privacidade\/configuracoes$/);
  const sheet = page.getByRole('dialog', { name: 'Privacidade e encarregado' });
  await sheet.getByLabel('Endereço da política de privacidade').fill('http://inseguro.example.com');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(sheet.getByText('Endereço completo, começando com https://').last()).toBeVisible();
  await sheet.getByLabel('Nome do encarregado (DPO)').fill(`Dra. Encarregada ${tag}`);
  await sheet.getByLabel('E-mail do encarregado').fill('dpo@aurora.example.com');
  await sheet.getByLabel('Endereço da política de privacidade').fill('https://aurora.example.com/privacidade');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page).toHaveURL(/\/privacidade$/);

  await page.goto('/privacidade/configuracoes');
  await expect(page.getByRole('dialog', { name: 'Privacidade e encarregado' }).getByLabel('Nome do encarregado (DPO)')).toHaveValue(`Dra. Encarregada ${tag}`);
});
