import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Care AI day 0–5 (screen 12), end to end: the professional signs the record of a procedure,
 * which starts the follow-up; the patient answers on WhatsApp with warning signs; the reply is
 * urgent at once (the clinic's red-flag words), the patient gets the pre-approved safety message,
 * the named professional is notified and takes the alert. WhatsApp goes to this spec's fake
 * Graph API (WHATSAPP_GRAPH_BASE_URL), never the real network.
 */
const APP_SECRET = process.env.WHATSAPP_APP_SECRET ?? 'e2e-whatsapp-app-secret';
const PLATFORM_NUMBER = process.env.WHATSAPP_PHONE_NUMBER_ID ?? '100000000000001';
const GRAPH_PORT = Number(
  process.env.E2E_GRAPH_PORT ??
    Number(new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').port || 3000) + 6,
);
const graphBodies: string[] = [];
let server: Server;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      graphBodies.push(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          messaging_product: 'whatsapp',
          messages: [{ id: `wamid.CARE${graphBodies.length}` }],
          success: true,
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(GRAPH_PORT, '127.0.0.1', r));
});
test.afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function useCentro(page: Page) {
  const session = (await (await page.request.get('/v1/auth/session')).json()) as {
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
  const cookies = await page.context().cookies();
  const csrf = decodeURIComponent(
    cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '',
  );
  return {
    'X-Org-Id': m.organizationId,
    'X-Clinic-Id': clinicId,
    'x-csrf-token': csrf,
    'content-type': 'application/json',
  };
}

test.describe('Care AI follow-up', () => {
  test('signed record → follow-up → patient reply with warning signs → urgent alert to the named professional', async ({
    page,
    request,
  }) => {
    // Webhooks come from Meta's servers: no browser session cookies (a cookie request would need CSRF).
    await signIn(page, DEV.professional);
    const headers = await useCentro(page);
    const api = async <T>(method: 'GET' | 'POST', path: string, data?: unknown): Promise<T> => {
      const r =
        method === 'GET'
          ? await page.request.get(`/v1${path}`, { headers })
          : await page.request.post(`/v1${path}`, { headers, data: data ?? {} });
      expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
      return (await r.json()) as T;
    };
    // Fernanda (seeded with WhatsApp +55 11 98765-0004 and the follow-up consent) gets a filler today.
    const patient = (await api<{ items: { id: string }[] }>('GET', '/patients?q=Fernanda%20Lima')).items[0]!;
    const procedure = (
      await api<{ items: { id: string; category: string }[] }>('GET', '/procedures')
    ).items.find((p) => p.category === 'filler')!;
    const session = await api<{ id: string }>('POST', '/sessions', {
      patientId: patient.id,
      procedureId: procedure.id,
      startsAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    const record = await api<{ id: string }>('POST', '/records', {
      sessionId: session.id,
      notes: `Preenchimento labial ${unique()}. Sem intercorrências.`,
      applications: [],
    });
    await api('POST', `/records/${record.id}/sign`, {});

    await page.goto('/cuidados?filtro=all');
    await expect(page.getByRole('heading', { name: 'Cuidados', level: 1 })).toBeVisible();
    await expect(page.getByRole('link').filter({ hasText: 'Fernanda Lima' }).first()).toBeVisible();

    // The patient answers on WhatsApp with warning signs.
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
                metadata: { phone_number_id: PLATFORM_NUMBER },
                contacts: [{ wa_id: '5511987650004', profile: { name: 'Fernanda' } }],
                messages: [
                  {
                    from: '5511987650004',
                    id: `wamid.CARE${unique()}`,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'Estou com febre e saindo pus do lábio' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const hook = await request.post('/v1/webhooks/whatsapp', {
      data: Buffer.from(body),
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`,
      },
    });
    expect(hook.status()).toBe(200);

    // The alert reaches the dashboard (worker applies the webhook) and the professional is notified.
    const alert = page
      .getByRole('link')
      .filter({ hasText: 'Fernanda Lima' })
      .filter({ hasText: 'urgente' })
      .first();
    await expect(async () => {
      await page.reload();
      await expect(alert).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await expect(alert).toContainText('possível infecção');
    const notes = await api<{ items: { category: string; link: string }[] }>(
      'GET',
      '/notifications?limit=20',
    );
    expect(notes.items.some((n) => n.category === 'care.red_flag' && n.link.startsWith('/cuidados/'))).toBe(
      true,
    );
    // The patient got the clinic's pre-approved safety message (through the Cloud API).
    await expect
      .poll(() => graphBodies.some((b) => b.includes('Recebemos sua mensagem')), { timeout: 45_000 })
      .toBe(true);

    // The professional opens it (exact alert in the URL) and takes it.
    await alert.click();
    await expect(page).toHaveURL(/\/cuidados\/[0-9a-f-]{36}\?filtro=all&alerta=[0-9a-f-]{36}$/);
    const sheet = page.getByRole('dialog', { name: 'Acompanhamento pós-procedimento' });
    await expect(sheet.getByText('Estou com febre e saindo pus do lábio')).toBeVisible();
    await sheet.getByRole('button', { name: 'Assumir (eu cuido)' }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
    await expect(sheet.getByText(/está cuidando/)).toBeVisible();
  });
});
