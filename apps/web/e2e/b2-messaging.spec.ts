import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Secretary AI inbox (screen 10), end to end: a WhatsApp message arrives by webhook (signed with
 * X-Hub-Signature-256), shows up unassigned, a person takes it and replies; the reply leaves
 * through the WhatsApp Cloud API. The stack points WHATSAPP_GRAPH_BASE_URL at the fake Graph API
 * this spec runs (never the real network) — see the WhatsApp variables below, which the API and
 * the worker must be started with.
 */
const APP_SECRET = process.env.WHATSAPP_APP_SECRET ?? 'e2e-whatsapp-app-secret';
const PLATFORM_NUMBER = process.env.WHATSAPP_PHONE_NUMBER_ID ?? '100000000000001';
const GRAPH_PORT = Number(
  process.env.E2E_GRAPH_PORT ??
    Number(new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').port || 3000) + 6,
);

interface GraphCall {
  path: string;
  body: Record<string, unknown>;
}
const graphCalls: GraphCall[] = [];
let server: Server;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      const path = (req.url ?? '/').replace(/^\/v\d+\.\d+/, '').split('?')[0]!;
      graphCalls.push({ path, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (/\/messages$/.test(path) && body.status !== 'read')
        res.end(
          JSON.stringify({
            messaging_product: 'whatsapp',
            messages: [{ id: `wamid.E2E${graphCalls.length}` }],
          }),
        );
      else res.end(JSON.stringify({ success: true, id: `x${graphCalls.length}` }));
    });
  });
  await new Promise<void>((r) => server.listen(GRAPH_PORT, '127.0.0.1', r));
});
test.afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** The seeded organization and its Centro unit, selected for the browser. */
async function useCentro(page: Page) {
  const res = await page.request.get('/v1/auth/session');
  const session = (await res.json()) as {
    memberships: {
      organizationId: string;
      organizationName: string;
      clinics: { id: string; name: string }[];
    }[];
  };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinicId = m.clinics.find((c) => c.name === 'Aurora Centro')!.id;
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000');
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: url.hostname, path: '/' },
  ]);
  return { orgId: m.organizationId, clinicId };
}

function webhook(from: string, name: string, text: string) {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '551130000000', phone_number_id: PLATFORM_NUMBER },
              contacts: [{ wa_id: from, profile: { name } }],
              messages: [
                {
                  from,
                  id: `wamid.IN${unique()}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  return { body, signature: `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}` };
}

test.describe('Secretary AI inbox', () => {
  test('an inbound WhatsApp message shows up unassigned; a person takes it and replies through the Cloud API', async ({
    page,
    request,
  }) => {
    // Webhooks come from Meta's servers: no browser session cookies (a cookie request would need CSRF).
    await signIn(page, DEV.owner);
    const tenant = await useCentro(page);
    const channel = await page.request.get('/v1/messaging/channel', {
      headers: { 'X-Org-Id': tenant.orgId, 'X-Clinic-Id': tenant.clinicId },
    });
    expect(channel.ok()).toBeTruthy();
    const { routingCode, mode } = (await channel.json()) as {
      routingCode: string | null;
      mode: string | null;
    };
    expect(
      mode,
      'the stack must run with the platform WhatsApp number configured (WHATSAPP_* variables)',
    ).toBe('platform');

    // A first contact from a new number (the clinic's start link puts its code in the message).
    const text = `${routingCode} Oi! Vocês fazem harmonização? ${unique()}`;
    const w = webhook(`55119${Math.floor(10_000_000 + Math.random() * 89_999_999)}`, 'Bianca Moura', text);
    const sent = await request.post('/v1/webhooks/whatsapp', {
      data: Buffer.from(w.body),
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': w.signature },
    });
    expect(sent.status()).toBe(200);
    const forged = await request.post('/v1/webhooks/whatsapp', {
      data: Buffer.from(w.body),
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' },
    });
    // A wrong signature is refused as unauthenticated, with the shared error code.
    expect(forged.status()).toBe(401);
    expect(((await forged.json()) as { error: { code: string } }).error.code).toBe('webhook_invalid');

    await page.goto('/mensagens?filtro=unassigned');
    await expect(page.getByRole('heading', { name: 'Mensagens', level: 1 })).toBeVisible();
    const item = page.getByRole('link').filter({ hasText: text });
    await expect(async () => {
      await page.reload();
      await expect(item).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 45_000 });
    await expect(item.getByText('novo · resposta humana')).toBeVisible();

    await item.click();
    await expect(page).toHaveURL(/\/mensagens\/[0-9a-f-]{36}\?filtro=unassigned$/);
    await expect(page.getByText('Primeiro contato deste número', { exact: false })).toBeVisible();

    await page.getByRole('link', { name: 'Atribuir' }).click();
    await expect(page).toHaveURL(/\/atribuir/);
    const dialog = page.getByRole('dialog', { name: 'Responsável pela conversa' });
    await dialog.getByText(/^Eu \(/).click();
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
    await expect(page).toHaveURL(/\/mensagens\/[0-9a-f-]{36}\?filtro=unassigned$/);
    await expect(page.getByRole('link', { name: /Responsável: / })).toBeVisible();

    const reply = `Olá, Bianca! Fazemos sim. ${unique()}`;
    await page.getByRole('textbox', { name: 'Escrever mensagem…' }).fill(reply);
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(page.getByText(reply)).toBeVisible();
    await expect
      .poll(
        () =>
          graphCalls.some(
            (c) => c.path === `/${PLATFORM_NUMBER}/messages` && JSON.stringify(c.body).includes(reply),
          ),
        { timeout: 45_000 },
      )
      .toBe(true);

    // Back to the list: the conversation is answered and owned (filter kept in the URL).
    await page
      .getByRole('link', { name: 'Minhas' })
      .or(page.getByRole('button', { name: /Minhas/ }))
      .first()
      .click();
    await expect(page.getByRole('link').filter({ hasText: reply })).toBeVisible();
  });
});
