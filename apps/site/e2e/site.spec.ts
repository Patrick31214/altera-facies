import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

/**
 * The public site (screen 14) against the running stack: landing in pt-BR and en, the waitlist
 * form (validation, consent, submission), the double opt-in through the e-mailed link (the
 * worker's file outbox), the referral link and an accessibility check. Every run uses a new
 * e-mail, so the file can run repeatedly against the same database.
 */
const MAIL_DIR = process.env.MAIL_OUTBOX_DIR ?? fileURLToPath(new URL('../../../.tmp/mail/', import.meta.url));
const require = createRequire(import.meta.url);

interface Mail {
  to: string;
  subject: string;
  text: string;
}

async function waitForMail(to: string, after: number): Promise<Mail> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (existsSync(MAIL_DIR)) {
      const names = readdirSync(MAIL_DIR)
        .filter((n) => n.endsWith('.json') && Number.parseInt(n, 10) >= after - 1_000)
        .sort();
      for (const name of names) {
        const mail = JSON.parse(readFileSync(join(MAIL_DIR, name), 'utf8')) as Mail;
        if (mail.to === to && /confirmar\?token=/.test(mail.text)) return mail;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no confirmation e-mail for ${to} in ${MAIL_DIR}`);
}

const unique = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

async function fillForm(page: Page, email: string) {
  const form = page.locator('#lista form');
  await form.getByLabel('Nome', { exact: true }).fill('Dra. Teste E2E');
  await form.getByLabel('E-mail', { exact: true }).fill(email);
  await form.getByLabel('Área de atuação').selectOption('dentist');
  return form;
}

test('the landing renders the hero, the call to action and the sections in pt-BR', async ({ page }) => {
  const res = await page.goto('/pt-br');
  expect(res?.status()).toBe(200);
  expect(res?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  await expect(page.getByRole('heading', { level: 1 })).toContainText('O rosto');
  await expect(page.locator('h1 em')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Entrar na lista de espera' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /Da primeira mensagem/ })).toBeVisible();
  await expect(page.getByText('Para quem aplica')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Indique colegas e suba na fila' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute('href', /\/en$/);
});

test('"/" goes to the visitor’s language, and the landing works in English', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'en-US', extraHTTPHeaders: { 'accept-language': 'en-US,en;q=0.9' } });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page).toHaveURL(/\/en$/);
  // The hero copy is the Founder's published content (it may fall back to another language); the site's own texts are English.
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('link', { name: 'Waitlist' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Join the waitlist' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Join the list' })).toBeVisible();
  await context.close();
});

test('the waitlist form validates, requires the privacy consent, and asks to confirm the e-mail', async ({ page }) => {
  await page.goto('/pt-br?pais=BR#lista');
  const form = page.locator('#lista form');
  await form.getByRole('button', { name: 'Entrar na lista' }).click();
  await expect(form.getByRole('alert').first()).toHaveText('Corrija os campos destacados.');
  await expect(form.getByText('Para entrar na lista, aceite a Política de Privacidade.')).toBeVisible();
  await expect(form.getByLabel('Nome', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await form.getByLabel('E-mail', { exact: true }).fill('nao-e-email');
  await expect(form.getByLabel(/Quero receber novidades/)).not.toBeChecked();
  await form.getByRole('button', { name: 'Entrar na lista' }).click();
  await expect(form.getByText('Informe um e-mail válido.')).toBeVisible();

  const email = `e2e-site-${unique()}@example.com`;
  await fillForm(page, email);
  await form.getByLabel(/Li e aceito a/).check();
  await form.getByRole('button', { name: 'Entrar na lista' }).click();
  await expect(page.getByRole('heading', { name: 'Confirme seu e-mail' })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
});

test('the e-mailed link confirms the place in line and gives a referral link that carries the code', async ({ page }) => {
  const email = `e2e-site-confirm-${unique()}@example.com`;
  const started = Date.now();
  await page.goto('/pt-br#lista');
  const form = await fillForm(page, email);
  await form.getByLabel(/Li e aceito a/).check();
  await form.getByRole('button', { name: 'Entrar na lista' }).click();
  await expect(page.getByRole('heading', { name: 'Confirme seu e-mail' })).toBeVisible();

  const mail = await waitForMail(email, started);
  const token = /confirmar\?token=([\w-]+)/.exec(mail.text)?.[1];
  expect(token).toBeTruthy();
  await page.goto(`/pt-br/confirmar?token=${token}`);
  await expect(page.getByRole('heading', { name: 'Você está na lista!' })).toBeVisible();
  await expect(page.getByTestId('position')).toHaveText(/Sua posição: #\d+/);
  const link = (await page.locator('.copy code').textContent()) ?? '';
  const code = /ref=([\w-]+)/.exec(link)?.[1];
  expect(code).toBeTruthy();

  // Back on the landing, this browser sees its own position in the referral card.
  await page.goto('/pt-br');
  await expect(page.locator('#indicacao .referral__n')).toHaveText(/#\d+/);

  // A colleague opening the referral link gets the code in the form.
  await page.goto(`/pt-br/indicacao/${code}`);
  await expect(page).toHaveURL(new RegExp(`ref=${code}`));
  await expect(page.getByText('Você chegou por uma indicação')).toBeVisible();

  // An invalid confirmation link says so.
  await page.goto('/pt-br/confirmar?token=invalid-token-0000000000');
  await expect(page.getByRole('heading', { name: 'Link inválido ou expirado' })).toBeVisible();

  // The e-mail's unsubscribe link opens a real page; leaving needs a click (scanners only GET).
  const unsubscribe = /https?:\/\/[^\s]+\/descadastrar\?token=[\w-]+/.exec(mail.text)?.[0];
  expect(unsubscribe).toBeTruthy();
  await page.goto(new URL(unsubscribe!).pathname + new URL(unsubscribe!).search);
  await page.getByRole('button', { name: 'Sair da lista' }).click();
  await expect(page.getByText('Pronto: você saiu da lista.', { exact: false })).toBeVisible();
});

test.describe('accessibility', () => {
  test.use({ bypassCSP: true });
  for (const path of ['/pt-br', '/pt-br/lista', '/en/privacidade']) {
    test(`${path} has no WCAG 2.2 A/AA violations`, async ({ page }) => {
      await page.goto(path);
      await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
      const result = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (ctx: Document, opts: unknown) => Promise<{ violations: { id: string; nodes: unknown[] }[] }> } }).axe;
        return axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
      });
      expect(result.violations.map((v) => `${v.id} (${v.nodes.length})`)).toEqual([]);
    });
  }
});

test('performance: no layout shift on load and no third-party requests', async ({ page }) => {
  const hosts = new Set<string>();
  page.on('request', (r) => hosts.add(new URL(r.url()).host));
  await page.goto('/pt-br', { waitUntil: 'networkidle' });
  const cls = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let total = 0;
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!e.hadRecentInput) total += e.value;
        }).observe({ type: 'layout-shift', buffered: true });
        setTimeout(() => resolve(total), 1000);
      }),
  );
  expect(cls).toBeLessThan(0.05);
  expect([...hosts]).toEqual([new URL(page.url()).host]);
});
