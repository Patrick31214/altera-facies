import type { Browser, Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Build 4 — the work queues (/founder/agentes/filas) and the lead import. The Founder changes a
 * queue's deadline in "Prazos e escalonamento" (a sheet with its own URL; saving closes it with
 * "Alterações salvas" and the filters stay), assigns a new work item to a seeded agent and
 * completes it, then previews a CSV import (the server's dry run: new, duplicate and invalid rows)
 * and imports it. Names are unique and the deadline is put back, so the file runs repeatedly
 * against the same database.
 */
test.describe.configure({ mode: 'serial' });

interface Settings {
  queues: { queue: string; slaMinutes: number; warnMinutes: number; escalate: boolean }[];
}

let page: Page;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  await signIn(page, DEV.founder);
});

test.afterAll(async () => {
  await page.context().close();
});

const customSla = async () => ((await (await page.request.get('/v1/founder/queues/settings')).json()) as Settings).queues.find((q) => q.queue === 'custom')!;

async function setCustomSla(minutes: number) {
  await page.getByRole('link', { name: 'Prazos e escalonamento' }).click();
  await expect(page).toHaveURL(/\/founder\/agentes\/filas\/prazos\?fila=custom/);
  const sheet = page.getByRole('dialog', { name: 'Prazos e escalonamento' });
  const sla = sheet.getByLabel('Tarefa · Prazo (SLA)');
  await sla.fill(String(minutes));
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  // Closing returns to the queues exactly as they were (the filter stays).
  await expect(page).toHaveURL(/\/founder\/agentes\/filas\?fila=custom$/);
}

test('changes a queue deadline in its own sheet and puts it back', async () => {
  const before = await customSla();
  await page.goto('/founder/agentes/filas?fila=custom');
  await expect(page.getByRole('heading', { name: 'Filas de trabalho', level: 1 })).toBeVisible();
  const next = before.slaMinutes >= 43_000 ? before.slaMinutes - 60 : before.slaMinutes + 60;
  await setCustomSla(next);
  expect((await customSla()).slaMinutes).toBe(next);
  await setCustomSla(before.slaMinutes);
  expect((await customSla()).slaMinutes).toBe(before.slaMinutes);
});

test('a warning after the deadline is refused before saving', async () => {
  await page.goto('/founder/agentes/filas/prazos');
  const sheet = page.getByRole('dialog', { name: 'Prazos e escalonamento' });
  await sheet.getByLabel('Tarefa · Prazo (SLA)').fill('30');
  await sheet.getByLabel('Tarefa · Avisar antes').fill('45');
  await expect(sheet.getByText('O aviso precisa vir antes do prazo.')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/founder\/agentes\/filas$/);
});

test('assigns a work item to an agent and completes it', async () => {
  const title = `Ligar para a Clínica Aurora ${unique()}`;
  await page.goto('/founder/agentes/filas?fila=custom');
  await page.getByRole('link', { name: 'Novo item' }).click();
  await expect(page).toHaveURL(/\/founder\/agentes\/filas\/novo\?fila=custom/);
  const sheet = page.getByRole('dialog', { name: 'Novo item' });
  await sheet.getByRole('textbox', { name: 'Item' }).fill(title);
  await sheet.getByRole('combobox', { name: 'Responsável' }).click();
  await page.getByRole('option', { name: 'Lucas Ferreira' }).click();
  await sheet.getByRole('button', { name: 'Criar item' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/agentes\/filas\?fila=custom$/);
  const row = page.getByRole('row').filter({ hasText: title });
  await expect(row).toBeVisible();
  await expect(row.getByText('Lucas Ferreira')).toBeVisible();
  await row.getByRole('button', { name: 'Concluir' }).click();
  await expect(page.getByRole('row').filter({ hasText: title })).toHaveCount(0);
});

test('previews a CSV import with the server’s checks, then imports the new rows', async () => {
  const tag = unique();
  const csv = [
    'Nome;E-mail;Telefone;Clínica;País',
    `Dra. Prévia ${tag};previa.${tag}@exemplo.com.br;;Clínica Prévia;BR`,
    'Dra. Helena Prado;helena@clinicasol.com.br;;Clínica Sol;BR',
    `Telefone Ruim ${tag};;12;;BR`,
    `X;x.${tag}@exemplo.com.br;;;BR`,
  ].join('\n');
  await page.goto('/founder/agentes/leads');
  await page.getByRole('link', { name: 'Importar CSV' }).click();
  await expect(page).toHaveURL(/\/founder\/agentes\/leads\/importar/);
  const sheet = page.getByRole('dialog', { name: 'Importar leads' });
  await sheet.getByRole('textbox', { name: 'Ou cole o conteúdo' }).fill(csv);
  const preview = sheet.getByRole('table', { name: 'Prévia da importação' });
  // The browser already knows "X" is too short.
  await expect(preview.getByRole('row').filter({ hasText: 'curto demais' })).toHaveCount(1);
  await sheet.getByRole('button', { name: 'Verificar linhas' }).click();
  await expect(sheet.getByText('Verificação concluída')).toBeVisible();
  await expect(sheet.getByText(/1 serão criados · 1 já existem e serão ignorados · 2 com erro/)).toBeVisible();
  await expect(preview.getByRole('row').filter({ hasText: 'Dra. Helena Prado' }).getByText('já existe')).toBeVisible();
  await expect(preview.getByRole('row').filter({ hasText: `Telefone Ruim ${tag}` }).getByText(/telefone inválido/)).toBeVisible();
  await sheet.getByRole('button', { name: 'Importar 1 leads' }).click();
  await expect(page.getByText(/1 leads importados · 1 já existiam/)).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/agentes\/leads$/);
});
