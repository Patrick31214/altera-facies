import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/**
 * Emergency Assist (screen 9) works offline: the professional opens it once online (the approved
 * protocols, the contacts and the hyaluronidase stock are kept on the device), the connection drops,
 * they run the vascular-occlusion protocol — steps, signs with a note, a hyaluronidase dose — and every
 * record waits in the outbox; back online, everything reaches the server exactly once.
 */
test.use({ viewport: { width: 414, height: 900 }, hasTouch: true });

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
  return { orgId: m.organizationId, clinicId: clinic.id };
}

test('runs a protocol offline and syncs the incident when back online', async ({ page, context }) => {
  await signIn(page, DEV.professional);
  const tenant = await chooseUnit(page, 'Aurora Centro');
  await page.goto('/emergencia');
  await expect(page.getByRole('heading', { name: 'Qual é a emergência?' })).toBeVisible();
  const protocol = page.getByRole('button', { name: /Suspeita de oclusão vascular/ });
  await expect(protocol).toBeVisible();
  await expect(page.getByText('SAMU')).toBeVisible();
  // Let the service worker take control so the outbox can ask for a Background Sync.
  await page.evaluate(async () => {
    await navigator.serviceWorker?.ready;
  });

  // ── The connection drops ──
  await context.setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: /Sem conexão|offline/i }).first()).toBeVisible();

  await protocol.click();
  const start = page.getByRole('dialog', { name: /Suspeita de oclusão vascular/ });
  await start.getByLabel(/Região e produto/).fill('lábio superior · AH 0,4 ml');
  await start.getByRole('button', { name: 'Iniciar agora' }).click();

  await expect(page.getByRole('timer')).toBeVisible();
  await expect(page).toHaveURL(/intercorrencia=[0-9a-f-]{36}/);
  const incidentId = new URL(page.url()).searchParams.get('intercorrencia')!;
  await expect(page.getByText(/aguardando conexão|registrando neste aparelho/)).toBeVisible();

  // Step 1: stop injecting.
  await page.getByRole('button', { name: /Interromper a aplicação/ }).click();
  await page.getByRole('dialog', { name: 'Interromper a aplicação' }).getByRole('button', { name: 'Feito' }).click();
  await expect(page.getByRole('button', { name: /Interromper a aplicação/ })).toContainText('registrado');

  // Step 2: warning signs, with a note.
  await page.getByRole('button', { name: /Sinais de alerta avaliados/ }).click();
  const signs = page.getByRole('dialog', { name: 'Sinais de alerta avaliados' });
  await signs.getByLabel(/Anotação deste passo/).fill('palidez e livedo no lábio superior');
  await signs.getByRole('button', { name: 'Sinais avaliados' }).click();
  await expect(page.getByRole('button', { name: /Sinais de alerta avaliados/ })).toContainText('registrado');

  // Step 4: hyaluronidase — the lot comes from the device's copy of the stock; record a dose.
  await page.getByRole('button', { name: /Hialuronidase em estoque/ }).click();
  const stock = page.getByRole('dialog', { name: 'Hialuronidase em estoque' });
  await expect(stock.getByText(/HY-2025-17/).first()).toBeVisible();
  await stock.getByLabel('Quantidade').fill('1');
  await stock.getByRole('button', { name: 'Registrar dose' }).click();
  await expect(page.getByText('Dose registrada com o horário.', { exact: true }).first()).toBeVisible();
  await stock.getByRole('button', { name: 'Estoque conferido' }).click();

  await expect(page.getByText(/registro\(s\) aguardando conexão/)).toBeVisible();
  const timeline = page.getByRole('region', { name: 'Linha do tempo' });
  await expect(timeline.getByText(/Dose: 1 vial · lote HY-2025-17/)).toBeVisible();

  // ── Back online: the outbox replays in order, each request once ──
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('Registro sincronizado')).toBeVisible({ timeout: 45_000 });

  const server = await page.evaluate(
    async ({ id, orgId, clinicId }) => {
      const r = await fetch(`/v1/emergency/incidents/${id}`, { headers: { 'x-org-id': orgId, 'x-clinic-id': clinicId } });
      return (await r.json()) as { status: string; context: string; events: { kind: string; stepId: string | null; note: string | null; dose: { stock: string; lotCode: string | null } | null }[] };
    },
    { id: incidentId, ...tenant },
  );
  expect(server.status).toBe('open');
  expect(server.context).toBe('lábio superior · AH 0,4 ml');
  const mine = server.events.filter((e) => e.kind !== 'escalated' && e.kind !== 'acknowledged');
  expect(mine.map((e) => `${e.kind}:${e.stepId ?? ''}`)).toEqual([
    'started:',
    'step_completed:stop',
    'step_completed:signs',
    'dose_given:hyaluronidase',
    'step_completed:hyaluronidase',
  ]);
  expect(mine.find((e) => e.kind === 'step_completed' && e.stepId === 'signs')?.note).toBe('palidez e livedo no lábio superior');
  expect(mine.find((e) => e.kind === 'dose_given')?.dose).toMatchObject({ lotCode: 'HY-2025-17', stock: 'deducted' });
  // The named responders were called (escalation runs on the server).
  expect(server.events.some((e) => e.kind === 'escalated')).toBe(true);

  // Ending it (online) closes the incident with its outcome.
  await page.getByRole('button', { name: 'Encerrar intercorrência' }).click();
  const end = page.getByRole('dialog', { name: 'Encerrar intercorrência' });
  await end.getByRole('button', { name: 'Encerrar agora' }).click();
  await expect(page.getByText('Intercorrência encerrada.', { exact: true })).toBeVisible();
});

test('the medical lead sees the protocols, their versions and the approval', async ({ page }) => {
  await signIn(page, DEV.owner);
  await chooseUnit(page, 'Aurora Centro');
  await page.goto('/emergencia/gestao?tab=protocolos');
  const row = page.getByRole('link', { name: /Anafilaxia/ });
  await expect(row).toContainText('aprovada por');
  await row.click();
  await expect(page).toHaveURL(/\/emergencia\/protocolos\/[0-9a-f-]{36}$/);
  const sheet = page.getByRole('dialog', { name: 'Anafilaxia' });
  await expect(sheet.getByText('Adrenalina intramuscular')).toBeVisible();
  await expect(sheet.getByText(/Versão 1 · aprovada por/)).toBeVisible();
  // Closing returns to the list exactly where it was.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/emergencia\/gestao\?tab=protocolos$/);
});
