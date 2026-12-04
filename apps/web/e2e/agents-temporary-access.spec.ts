import type { Browser, BrowserContext, Page } from '@playwright/test';
import { DEV, acceptInvitationAsNewAccount, expect, signIn, test, unique } from './fixtures';

/**
 * Build 4 — screen 17, "Acesso temporário por link": the Founder gives a sales agent access for a
 * few hours to only what the Founder releases (law 6: never more than the Founder holds, at
 * platform scope). The agent accepts the link (password + mandatory 2FA) and works; the access
 * shows with its expiry in the list and in the team hierarchy; the Founder ends it with a reason
 * and the agent loses the access at once. Every run uses its own agent.
 */
test.describe.configure({ mode: 'serial' });

const HOURS = 4;
const PERMISSION = 'sales.lead.work';
const contexts: BrowserContext[] = [];
let browser: Browser;
let founder: Page;
let agent: Page;
const id = unique();
const name = `Agente Temporário ${id}`;
const email = `agente.${id}@altera.test`;
let link = '';

/** As fmt.dateTime shows it (apps/web/src/features/founder/format.ts). */
const dateTime = (iso: string) =>
  new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

interface TemporaryAccess {
  id: string;
  name: string;
  permissions: string[];
  accessExpiresAt: string;
  status: 'pending' | 'active' | 'expired' | 'revoked';
}

async function access(): Promise<TemporaryAccess> {
  const res = await founder.request.get('/v1/founder/temporary-access');
  expect(res.ok()).toBeTruthy();
  const found = ((await res.json()) as { items: TemporaryAccess[] }).items.find((i) => i.name === name);
  expect(found, `temporary access of ${name}`).toBeTruthy();
  return found!;
}

async function newPage(): Promise<Page> {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  contexts.push(context);
  return context.newPage();
}

test.beforeAll(async ({ browser: b }: { browser: Browser }) => {
  browser = b;
  founder = await newPage();
  await signIn(founder, DEV.founder);
});

test.afterAll(async () => {
  await Promise.all(contexts.map((c) => c.close()));
});

test('the Founder creates a temporary access link for an agent, limited in hours and permissions', async () => {
  await founder.goto('/founder/agentes');
  await expect(founder.getByRole('heading', { name: 'Agentes e equipe', level: 1 })).toBeVisible();
  await founder.locator('.growth-tempbar').getByRole('link', { name: 'Criar link' }).click();
  await expect(founder).toHaveURL(/\/founder\/agentes\/acesso-temporario$/);
  const sheet = founder.getByRole('dialog').filter({ has: founder.getByRole('heading', { name: 'Acesso temporário por link' }) });
  await expect(sheet.getByText('Para uma auxiliar de um dia: nome e contato, expira em horas, só o que você liberar.')).toBeVisible();

  const create = sheet.getByRole('button', { name: 'Criar link' });
  await expect(create).toBeDisabled();
  await sheet.getByLabel(/^Nome/).fill(name);
  await sheet.getByLabel(/^E-mail \(para entrar com 2FA\)/).fill(email);
  await sheet.getByLabel(/^Expira em \(horas\)/).fill(String(HOURS));
  // Nothing released yet: the link cannot be created.
  await expect(create).toBeDisabled();
  await sheet.getByRole('searchbox', { name: 'Buscar permissão' }).fill(PERMISSION);
  const permission = sheet.locator('.growth-perms').getByRole('checkbox');
  await expect(permission).toHaveCount(1);
  await permission.click();
  await expect(sheet.getByText(/O que liberar \(só o que você tem\) · 1/)).toBeVisible();
  await create.click();

  const field = sheet.getByRole('textbox', { name: /^Link de acesso/ });
  await expect(field).toHaveValue(/\/convite\/[\w-]+$/);
  link = await field.inputValue();
  const created = await access();
  expect(created.permissions).toEqual([PERMISSION]);
  expect(created.status).toBe('pending');
  const hoursLeft = (Date.parse(created.accessExpiresAt) - Date.now()) / 3_600_000;
  expect(hoursLeft).toBeGreaterThan(HOURS - 0.1);
  expect(hoursLeft).toBeLessThanOrEqual(HOURS);
  await expect(sheet.getByText(`Envie o link para ${name}. O acesso termina em ${dateTime(created.accessExpiresAt)}.`)).toBeVisible();

  await sheet.locator('.growth-actions').getByRole('button', { name: 'Fechar' }).click();
  await expect(founder.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(founder).toHaveURL(/\/founder\/agentes$/);
});

test('the agent accepts the link and works with exactly what was released, until the expiry', async () => {
  expect(link).not.toBe('');
  agent = await newPage();
  await acceptInvitationAsNewAccount(agent, link, email);
  const session = (await (await agent.request.get('/v1/auth/session')).json()) as { grants: { key: string; scopeType: string; expiresAt: string | null }[] };
  const granted = await access();
  expect(granted.status).toBe('active');
  expect(session.grants.map((g) => g.key)).toEqual([PERMISSION]);
  expect(session.grants[0]!.scopeType).toBe('platform');
  expect(Date.parse(session.grants[0]!.expiresAt!)).toBe(Date.parse(granted.accessExpiresAt));

  await agent.goto('/founder/agentes/leads');
  await expect(agent.getByRole('heading', { name: 'Leads', level: 1 })).toBeVisible();
});

test('the access shows with its expiry in the list and in the team hierarchy', async () => {
  const granted = await access();
  const until = dateTime(granted.accessExpiresAt);
  await founder.goto('/founder/agentes?aba=equipe');
  const row = founder.getByRole('row').filter({ hasText: name });
  await expect(row.first()).toBeVisible();
  // The hierarchy: the agent, marked temporary until the expiry.
  await expect(founder.getByRole('row').filter({ hasText: `temporário até ${until}` }).filter({ hasText: name })).toBeVisible();
  // "Acessos temporários": the expiry and the state.
  const listed = founder.getByRole('table', { name: 'Acessos temporários' }).getByRole('row').filter({ hasText: name });
  await expect(listed).toContainText(until);
  await expect(listed).toContainText('ativo');
});

test('the Founder ends the access with a reason and the agent loses it at once', async () => {
  await founder.goto('/founder/agentes/acesso-temporario');
  const sheet = founder.getByRole('dialog').filter({ has: founder.getByRole('heading', { name: 'Acesso temporário por link' }) });
  const item = sheet.getByRole('listitem').filter({ hasText: name });
  await expect(item).toContainText(`temporário até ${dateTime((await access()).accessExpiresAt)}`);
  await expect(item).toContainText('ativo');
  await item.getByRole('button', { name: 'Encerrar agora' }).click();
  const confirm = founder.getByRole('alertdialog').filter({ has: founder.getByRole('heading', { name: 'Encerrar agora' }) });
  await confirm.getByLabel(/^Motivo/).fill('Teste de ponta a ponta: o trabalho terminou.');
  await confirm.getByRole('button', { name: 'Encerrar agora' }).click();
  await expect(founder.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(sheet.getByRole('listitem').filter({ hasText: name })).toContainText('encerrado');
  await expect(sheet.getByRole('listitem').filter({ hasText: name }).getByRole('button', { name: 'Encerrar agora' })).toHaveCount(0);
  expect((await access()).status).toBe('revoked');

  // The agent's grants are gone and the leads board is no longer reachable.
  const session = (await (await agent.request.get('/v1/auth/session')).json()) as { grants: { key: string }[] };
  expect(session.grants).toEqual([]);
  const leads = await agent.request.get('/v1/founder/leads');
  expect([403, 404]).toContain(leads.status());
  await agent.goto('/founder/agentes/leads');
  await expect(agent.getByRole('heading', { name: 'Leads', level: 1 })).toHaveCount(0);
});
