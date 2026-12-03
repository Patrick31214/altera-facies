import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, useUnit } from './fixtures';

/** Selects Clínica Aurora · Aurora Centro (the unit whose stock holds the seeded lots) and returns its ids. */
async function useCentro(page: Page) {
  const res = await page.request.get('/v1/auth/session');
  expect(res.ok()).toBeTruthy();
  const session = (await res.json()) as { user: { id: string }; memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[] };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinicId = m.clinics.find((c) => c.name === 'Aurora Centro')!.id;
  const url = new URL(page.url());
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: url.hostname, path: '/' },
  ]);
  return { orgId: m.organizationId, clinicId, userId: session.user.id };
}

async function apiHeaders(page: Page, t: { orgId: string; clinicId: string }) {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(csrf), 'x-org-id': t.orgId, 'x-clinic-id': t.clinicId, 'content-type': 'application/json' };
}

type Lot = { id: string; code: string; remaining: { value: number; unit: string } };

test.describe('Session screen', () => {
  test('checklist, filler record with the lot from stock, deducted once, signed and amended', async ({ page }) => {
    await signIn(page, DEV.owner);
    const t = await useCentro(page);
    const headers = await apiHeaders(page, t);
    const api = async <T,>(method: 'GET' | 'POST', path: string, data?: unknown): Promise<T> => {
      const r = method === 'GET' ? await page.request.get(`/v1${path}`, { headers }) : await page.request.post(`/v1${path}`, { headers, data: data ?? {} });
      expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
      return (await r.json()) as T;
    };
    const lotJV = async () => (await api<{ items: Lot[] }>('GET', '/stock/lots?inStock=true&limit=200')).items.find((l) => l.code === 'JV-88231')!;

    const patient = (await api<{ items: { id: string; displayName: string }[] }>('GET', '/patients?q=Juliana')).items[0]!;
    const session = await api<{ id: string }>('POST', '/sessions', { patientId: patient.id, startsAt: new Date().toISOString(), procedureSummary: 'Preenchimento labial' });
    const before = await lotJV();

    // Opened directly: the record underneath and the session over it, with its own URL.
    await page.goto(`/sessoes/${session.id}`);
    const sheet = page.getByRole('dialog', { name: patient.displayName });
    await expect(sheet).toBeVisible();

    // Hyaluronidase on hand is always visible, with the way into Emergency Assist.
    await expect(sheet.getByTestId('hyaluronidase')).toContainText('Hialuronidase disponível na unidade');
    await expect(sheet.getByTestId('hyaluronidase')).toContainText('HY-2025-17');
    await expect(sheet.getByRole('link', { name: 'Emergência: abrir protocolo' })).toHaveAttribute('href', '/emergencia');

    // Status: start the treatment.
    await sheet.getByRole('button', { name: 'Iniciar atendimento' }).click();
    await expect(page.getByText('Atendimento iniciado').first()).toBeVisible();

    // Clinical Checklist "Antes": tick and save; the save is confirmed and the sheet stays.
    await sheet.getByRole('radio', { name: /Antes/ }).click();
    await sheet.getByRole('checkbox', { name: 'Anamnese revisada' }).check();
    await sheet.getByRole('checkbox', { name: 'Termo de consentimento assinado' }).check();
    await sheet.getByRole('button', { name: 'Salvar etapa “Antes”' }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/sessoes/${session.id}`));

    // The record draft: a filler application with the lot picked from the unit's stock (expiry shown).
    await sheet.getByRole('button', { name: 'Escrever registro' }).click();
    const app = sheet.getByRole('listitem', { name: 'Aplicação 1' });
    await app.getByRole('combobox', { name: 'Tipo de produto' }).click();
    await page.getByRole('option', { name: 'Preenchedor' }).click();
    // Filler: the hyaluronidase reminder appears in the editor too.
    await expect(sheet.getByText(/Hialuronidase disponível \(lotes/)).toBeVisible();
    await app.getByRole('combobox', { name: /Lote/ }).click();
    const option = page.getByRole('option', { name: /JV-88231/ });
    await expect(option).toContainText(/val\.|validade/);
    await option.click();
    await app.getByRole('combobox', { name: 'Área' }).click();
    await page.getByRole('option').first().click();
    await app.getByRole('spinbutton', { name: 'Quantidade' }).fill('0,1');
    await sheet.getByRole('button', { name: 'Criar registro e baixar estoque' }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();

    // Stock deducted by lot exactly once at the human confirmation.
    // (The toast above may still be the checklist's: wait for the record itself before reading the lot.)
    await expect(sheet.getByRole('button', { name: 'Assinar registro' })).toBeVisible();
    await expect.poll(async () => Math.round((before.remaining.value - (await lotJV()).remaining.value) * 1000) / 1000).toBe(0.1);
    const afterCreate = await lotJV();

    // Sign (step-up when the sign-in is not recent): the signed record cannot change any more.
    await sheet.getByRole('button', { name: 'Assinar registro' }).click();
    await page.getByRole('dialog', { name: 'Assinar o registro clínico?' }).getByRole('button', { name: 'Assinar', exact: true }).click();
    await expect(page.getByText('Registro assinado').first()).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Salvar rascunho' })).toHaveCount(0);

    // Amend with a reason.
    await sheet.getByRole('button', { name: 'Adicionar adendo' }).click();
    const amend = page.getByRole('dialog', { name: 'Adendo ao registro assinado' });
    await amend.getByRole('textbox', { name: /Motivo/ }).fill('Correção do volume');
    await amend.getByRole('textbox', { name: /Texto do adendo/ }).fill('Volume real aplicado: 0,1 ml no vermelhão.');
    await amend.getByRole('button', { name: 'Salvar adendo' }).click();
    await expect(sheet.getByText('Correção do volume')).toBeVisible();

    // Signing and amending never deduct again.
    const afterAmend = await lotJV();
    expect(afterAmend.remaining.value).toBe(afterCreate.remaining.value);
    const records = await api<{ items: { status: string; amendments: unknown[] }[] }>('GET', `/patients/${patient.id}/records?sessionId=${session.id}`);
    expect(records.items).toHaveLength(1);
    expect(records.items[0]!.status).toBe('signed');
    expect(records.items[0]!.amendments).toHaveLength(1);

    // Closing returns to the patient's Sessions tab, where the session shows its signed record.
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(new RegExp(`/pacientes/${patient.id}\\?aba=sessoes`));
    await expect(page.getByText('Registro assinado').first()).toBeVisible();
  });

  test('the Sessions tab starts a session now and opens it over the record', async ({ page }) => {
    await signIn(page, DEV.owner);
    const t = await useCentro(page);
    const patients = (await (await page.request.get('/v1/patients?q=Helena', { headers: await apiHeaders(page, t) })).json()) as { items: { id: string; displayName: string }[] };
    const helena = patients.items[0]!;
    await page.goto(`/pacientes/${helena.id}?aba=sessoes`);
    await page.getByRole('button', { name: 'Iniciar sessão agora' }).click();
    await expect(page).toHaveURL(/\/sessoes\/[0-9a-f-]{36}/);
    const sheet = page.getByRole('dialog', { name: helena.displayName });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Checklist Clínico' })).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Segurança desta sessão' })).toBeVisible();
    // Closing goes back to exactly where it was opened.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/pacientes/${helena.id}\\?aba=sessoes`));
  });

  test('the unit manager edits the Clinical Checklist template; reception cannot', async ({ page }) => {
    await signIn(page, DEV.unitManager);
    await useCentro(page);
    await page.goto('/sessoes/checklist');
    const sheet = page.getByRole('dialog', { name: 'Modelo do Checklist Clínico' });
    await expect(sheet).toBeVisible();
    const custom = `Teste de alergia ${Date.now().toString(36)}`;
    await sheet.getByRole('textbox', { name: 'Novo item em “Antes”' }).fill(custom);
    await sheet.getByRole('button', { name: 'Adicionar' }).first().click();
    await sheet.getByRole('button', { name: 'Salvar modelo' }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();

    await page.goto('/sessoes/checklist');
    const again = page.getByRole('dialog', { name: 'Modelo do Checklist Clínico' });
    const item = again.getByRole('listitem').filter({ has: page.getByRole('textbox', { name: 'Texto do item' }) }).last();
    await expect(item.getByRole('textbox', { name: 'Texto do item' })).toHaveValue(custom);
    // Leave the unit's template as it was.
    await item.getByRole('button', { name: 'Remover item' }).click();
    await again.getByRole('button', { name: 'Salvar modelo' }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();

    await page.context().clearCookies();
    await signIn(page, DEV.reception);
    await useUnit(page, 'Aurora Jardins'); // reception works in Jardins only
    await page.goto('/sessoes/checklist');
    await expect(page.getByText('Você não tem permissão para editar o modelo do Checklist Clínico')).toBeVisible();
  });
});
