import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Patients and anamnesis (screen 4), end to end: a patient is registered in the sheet over the
 * list, found again by name, the record opens with its tabs; the anamnesis is filled over the
 * record, completing it is refused while required answers are missing, then completed with an
 * allergy that becomes an alert and a header chip; a correction makes a new version with a reason.
 */
test.describe.configure({ mode: 'serial' });

const name = `Helena Teste ${unique()}`;
let recordUrl = '';

test('registers a patient in the sheet over the list and finds them by name', async ({ page }) => {
  await signIn(page, DEV.owner);
  await page.goto('/pacientes');
  await expect(page.getByRole('heading', { name: 'Pacientes', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Novo paciente' }).click();
  await expect(page).toHaveURL(/\/pacientes\/novo/);
  const sheet = page.getByRole('dialog', { name: 'Novo paciente' });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Nome completo').fill(name);
  await sheet.getByLabel('Data de nascimento').fill('1990-04-12');
  await sheet.getByLabel('Celular').fill('+55 11 98888-7777');
  await sheet.getByRole('button', { name: 'Cadastrar paciente' }).click();
  await expect(page).toHaveURL(/\/pacientes\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Paciente cadastrado', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  await expect(page.getByText('Anamnese pendente')).toBeVisible();
  recordUrl = new URL(page.url()).pathname;

  // "Back" returns to the list (the form was replaced in the history), and the search finds them.
  await page.goBack();
  await expect(page).toHaveURL(/\/pacientes(\?|$)/);
  await page.getByRole('searchbox', { name: 'Buscar paciente' }).fill(name.split(' ').slice(0, 2).join(' '));
  await expect(page).toHaveURL(/q=/);
  await expect(page.getByRole('link', { name: new RegExp(name) }).first()).toBeVisible();
});

test('fills the anamnesis over the record: required answers, an allergy alert and the header chips', async ({ page }) => {
  expect(recordUrl, 'needs the patient from the previous test').not.toBe('');
  await signIn(page, DEV.owner);
  await page.goto(`${recordUrl}?aba=anamnese`);
  await expect(page.getByRole('tab', { name: 'Anamnese', selected: true })).toBeVisible();
  await page.getByRole('button', { name: 'Preencher anamnese' }).click();
  await expect(page).toHaveURL(/\/anamnese\/[0-9a-f-]{36}/);
  const sheet = page.getByRole('dialog', { name: 'Anamnese' });
  await expect(sheet).toBeVisible();

  // Completing with nothing answered is refused and points to the first missing question.
  await sheet.getByRole('button', { name: 'Concluir anamnese' }).click();
  await expect(page.getByText(/Faltam respostas obrigatórias/).first()).toBeVisible();
  await expect(sheet.getByText('Responda esta pergunta').first()).toBeVisible();

  // Every yes/no question: "Não", then the allergy question "Sim" with its details.
  const groups = sheet.getByRole('radiogroup');
  const count = await groups.count();
  for (let i = 0; i < count; i++) {
    const group = groups.nth(i);
    const no = group.getByRole('radio', { name: 'Não', exact: true });
    if (await no.count()) await no.click();
  }
  const allergy = sheet.locator('[id="q-allergies"]');
  await allergy.getByRole('radio', { name: 'Sim', exact: true }).click();
  await allergy.getByRole('textbox').fill('Dipirona');
  await sheet.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();

  // Remaining required questions (choices, text) are answered until completion succeeds.
  for (let attempt = 0; attempt < 6; attempt++) {
    await sheet.getByRole('button', { name: 'Concluir anamnese' }).click();
    const done = page.getByText(/Anamnese concluída/).first();
    const missing = sheet.locator('.anamnesis__q[data-missing]').first();
    await expect(done.or(missing)).toBeVisible();
    if (await done.isVisible()) break;
    const radio = missing.getByRole('radio').first();
    const box = missing.getByRole('checkbox').first();
    const date = missing.locator('input[type=date]').first();
    const text = missing.locator('input:not([type=checkbox]):not([type=radio]):not([type=date]), textarea').first();
    if (await radio.count()) await radio.click();
    else if (await box.count()) await box.click();
    else if (await date.count()) await date.fill('2024-01-10');
    else await text.fill('Nenhum');
  }
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${recordUrl}\\?aba=anamnese$`));
  await expect(page.getByText('Alergias', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Dipirona').first()).toBeVisible();

  // The allergy is an alert on the summary tab.
  await page.getByRole('tab', { name: 'Resumo' }).click();
  await expect(page.getByText('Dipirona').first()).toBeVisible();
});

test('a completed anamnesis is corrected with a reason as a new version', async ({ page }) => {
  expect(recordUrl, 'needs the patient from the previous test').not.toBe('');
  await signIn(page, DEV.owner);
  await page.goto(`${recordUrl}?aba=anamnese`);
  await page.getByRole('link', { name: 'Corrigir anamnese' }).click();
  const sheet = page.getByRole('dialog', { name: 'Corrigir anamnese concluída' });
  await expect(sheet).toBeVisible();
  await sheet.locator('[id="q-allergies"]').getByRole('textbox').fill('Dipirona e látex');
  await sheet.getByLabel('Motivo da correção').fill('Paciente lembrou de alergia a látex');
  await sheet.getByRole('button', { name: 'Salvar correção' }).click();
  await expect(page.getByText('Anamnese corrigida').first()).toBeVisible();
  await expect(page.getByText(/corrigida: Paciente lembrou/)).toBeVisible();
  await expect(page.getByText('Substituída').first()).toBeVisible();
});

test('the edit sheet opens from its own URL over the record and saving confirms', async ({ page }) => {
  expect(recordUrl, 'needs the patient from the previous test').not.toBe('');
  await signIn(page, DEV.owner);
  await page.goto(`${recordUrl}/editar`);
  const sheet = page.getByRole('dialog', { name: 'Corrigir dados do paciente' });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Profissão').fill('Arquiteta');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${recordUrl}$`));
});

test('a link to a patient that does not exist shows a clear state', async ({ page }) => {
  await signIn(page, DEV.owner);
  await page.goto('/pacientes/00000000-0000-4000-8000-000000000000');
  await expect(page.getByText('Paciente não encontrado')).toBeVisible();
});
