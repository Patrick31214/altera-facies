import type { Browser, BrowserContext, Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Build 4 — support end to end: the clinic owner opens a ticket from /ajuda, the Founder answers
 * it from the support center (/founder/suporte) and the owner sees the answer in the ticket.
 * Every run uses a unique subject, so it can repeat against the same database.
 */
test.describe.configure({ mode: 'serial' });

const subject = `Dúvida sobre a agenda ${unique()}`;
const answer = `Olá! Já ajustamos a sua agenda. ${unique()}`;
const contexts: BrowserContext[] = [];
let owner: Page;
let founder: Page;

async function open(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  contexts.push(context);
  const page = await context.newPage();
  await signIn(page, email);
  return page;
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  owner = await open(browser, DEV.owner);
  founder = await open(browser, DEV.founder);
});

test.afterAll(async () => {
  await Promise.all(contexts.map((c) => c.close()));
});

test('the owner opens a ticket from the help page', async () => {
  await owner.goto('/ajuda');
  await expect(owner.getByRole('heading', { name: 'Ajuda', level: 1 })).toBeVisible();
  await owner.getByRole('link', { name: 'Abrir chamado' }).first().click();
  await expect(owner).toHaveURL(/\/ajuda\/novo/);
  const sheet = owner.getByRole('dialog').filter({ hasText: 'Abrir chamado' });
  await sheet.getByLabel('Assunto').fill(subject);
  await sheet.getByLabel('Mensagem').fill('Os horários de sábado não aparecem para a recepção. Podem verificar?');
  await owner.getByRole('button', { name: 'Enviar chamado' }).click();
  // The toast (its text is also announced in the toast's live region).
  await expect(owner.getByText(/Chamado #\d+ aberto/).first()).toBeVisible();
  await expect(owner).toHaveURL(/\/ajuda(\?|$)/);
  await expect(owner.getByRole('link').filter({ hasText: subject })).toBeVisible();
});

test('the Founder finds it in the support center and answers', async () => {
  await founder.goto('/founder/suporte');
  await expect(founder.getByRole('heading', { name: 'Atendimento', level: 1 })).toBeVisible();
  await expect(founder.getByText('Ninguém fica sem resposta.')).toBeVisible();
  const search = founder.getByRole('searchbox', { name: 'Buscar por assunto ou #número' });
  await search.fill(subject);
  await search.press('Enter');
  await expect(founder).toHaveURL(/q=/);
  await founder.getByRole('link').filter({ hasText: subject }).click();
  await expect(founder).toHaveURL(/chamado=/);
  const conversation = founder.getByRole('region', { name: /Chamado #\d+/ });
  await expect(conversation.getByText('Os horários de sábado não aparecem')).toBeVisible();
  await conversation.getByRole('textbox', { name: 'Responder' }).fill(answer);
  await conversation.getByRole('button', { name: 'Responder', exact: true }).click();
  await expect(conversation.getByText(answer)).toBeVisible();
});

test('the owner sees the answer in the ticket', async () => {
  await owner.goto('/ajuda');
  await owner.getByRole('link').filter({ hasText: subject }).click();
  await expect(owner).toHaveURL(/\/ajuda\/chamados\//);
  const sheet = owner.getByRole('dialog').filter({ hasText: subject });
  await expect(sheet.getByText(answer)).toBeVisible();
  await expect(sheet.getByText('aguardando você')).toBeVisible();
});
