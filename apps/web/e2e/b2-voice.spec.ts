import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/**
 * Voice Clinic (screen 8) end to end: Chromium's fake microphone records a dictation, the browser
 * uploads it (resumable uploads, transient voice_audio), the worker scans it and sends it to the speech
 * service with the service signature (contracts §4), the transcript appears, and a person fills the
 * draft and confirms it as a draft record.
 *
 * The speech service here is a fake started by this spec on SPEECH_URL that verifies the signature with
 * SPEECH_HMAC_KEY exactly as services/speech does. The worker of the e2e stack must have the same two
 * variables (see the report: CI e2e environment).
 */
const SPEECH_URL = process.env.SPEECH_URL;
const SPEECH_KEY = process.env.SPEECH_HMAC_KEY;
const TRANSCRIPT = 'Aplicado toxina A, quatro unidades na glabela, lote C3456A. Sem intercorrências. Retorno em 14 dias.';

test.use({
  viewport: { width: 414, height: 900 },
  hasTouch: true,
  permissions: ['microphone'],
  // The recording orb breathes; with reduced motion it stays still (and clickable).
  reducedMotion: 'reduce',
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

let server: Server;
const received: { path: string; bytes: number }[] = [];
const seen = new Set<string>();

test.beforeAll(async () => {
  if (!SPEECH_URL || !SPEECH_KEY) throw new Error('SPEECH_URL and SPEECH_HMAC_KEY must be set for the e2e stack (worker and Playwright)');
  const port = Number(new URL(SPEECH_URL).port);
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const ts = String(req.headers['x-af-timestamp'] ?? '');
      const sig = String(req.headers['x-af-signature'] ?? '');
      const expected = createHmac('sha256', SPEECH_KEY).update(`${ts}\n${req.method}\n${path}\n${createHash('sha256').update(body).digest('hex')}`).digest('hex');
      const fresh = Math.abs(Date.now() / 1000 - Number(ts)) <= 300;
      const valid = sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
      if (!fresh || !valid || seen.has(sig)) {
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 'invalid_signature', message: 'x', details: {}, requestId: 'e2e' } }));
        return;
      }
      seen.add(sig);
      received.push({ path, bytes: body.length });
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({ text: TRANSCRIPT, language: 'pt', languageProbability: 0.99, durationSeconds: 3.2, speechSeconds: 3, segments: [{ id: 0, start: 0, end: 3.2, text: TRANSCRIPT }], model: 'whisper-e2e', processingMs: 40 }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

async function chooseUnit(page: Page, unitName: string) {
  const res = await page.request.get('/v1/auth/session');
  const session = (await res.json()) as { memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[] };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinic = m.clinics.find((c) => c.name === unitName)!;
  const url = new URL(page.url());
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/', sameSite: 'Strict' },
    { name: 'af_clinic', value: clinic.id, domain: url.hostname, path: '/', sameSite: 'Strict' },
  ]);
}

test('dictates with the microphone, transcribes on our speech service and confirms the draft record', async ({ page }) => {
  await signIn(page, DEV.professional);
  await chooseUnit(page, 'Aurora Centro');
  await page.goto('/voz');
  await expect(page.getByRole('heading', { name: 'Voice Clinic', level: 2 })).toBeVisible();

  await page.getByRole('button', { name: 'Tocar para ditar' }).click();
  await expect(page.getByRole('button', { name: 'Parar e transcrever' })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(2500);
  await page.getByRole('button', { name: 'Parar e transcrever' }).click();

  // The worker scanned, decrypted and sent the audio, signed, to the speech service.
  const transcript = page.getByRole('region', { name: 'Transcrição' });
  await expect(transcript.getByText(TRANSCRIPT)).toBeVisible({ timeout: 60_000 });
  expect(received.at(-1)?.path).toBe('/v1/transcriptions/pt-BR');
  expect(received.at(-1)?.bytes ?? 0).toBeGreaterThan(1000);
  await expect(page.getByText(/O áudio foi apagado definitivamente/)).toBeVisible();
  await expect(page).toHaveURL(/\/voz\?ditado=[0-9a-f-]{36}/);

  // No AI key in this stack: structuring says so (never faked) and the person fills the draft.
  await page.getByRole('button', { name: 'Estruturar prontuário' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('link', { name: 'Preencher manualmente' }).click();
  await expect(page).toHaveURL(/\/voz\/revisar\/[0-9a-f-]{36}/);
  const sheet = page.getByRole('dialog', { name: 'Revisar e confirmar' });
  await sheet.getByRole('searchbox', { name: 'Paciente' }).fill('Helena');
  await sheet.getByRole('button', { name: /Helena Duarte/ }).first().click();
  await sheet.getByRole('button', { name: 'Adicionar aplicação' }).click();
  await sheet.getByLabel('Quantidade').fill('4');
  await sheet.getByLabel('Lote').fill('C3456A');
  await expect(sheet.getByText('Ao confirmar: estoque −4 U · passaporte atualizado.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Confirmar e salvar rascunho' }).click();

  // Saved: the sheet closes with the confirmation, the page shows the record is saved.
  await expect(page.getByText('Prontuário salvo como rascunho — assine na ficha do paciente.').first()).toBeVisible();
  await expect(page).toHaveURL(/\/voz\?ditado=/);
  await expect(page.getByRole('dialog', { name: 'Revisar e confirmar' })).toHaveCount(0);
});
