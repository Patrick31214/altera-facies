import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/** Selects Clínica Aurora · Aurora Centro and returns its ids. */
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

/**
 * After a save the app can still be finishing its own navigation back to the session (at times a full document
 * load, which `networkidle` cannot see coming). A goto that navigation interrupts (net::ERR_ABORTED) is tried
 * again; any other failure fails the test.
 */
async function gotoAfterAppNavigation(page: Page, url: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.goto(url);
      return;
    } catch (error) {
      if (attempt >= 3 || !String(error).includes('net::ERR_ABORTED')) throw error;
      await page.waitForLoadState('load');
    }
  }
}

async function apiHeaders(page: Page, t: { orgId: string; clinicId: string }) {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(csrf), 'x-org-id': t.orgId, 'x-clinic-id': t.clinicId, 'content-type': 'application/json' };
}

/** A JPEG drawn in the browser (a test image, not a person), as Playwright's file payload. */
async function testJpeg(page: Page, name: string, hue: number) {
  const base64 = await page.evaluate(async (h) => {
    const c = document.createElement('canvas');
    c.width = 800;
    c.height = 1000;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 800, 1000);
    grad.addColorStop(0, `hsl(${h} 40% 70%)`);
    grad.addColorStop(1, `hsl(${h + 40} 40% 40%)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 800, 1000);
    g.fillStyle = '#f2d7c4';
    g.beginPath();
    g.ellipse(400, 470, 230, 300, 0, 0, Math.PI * 2);
    g.fill();
    const blob = await new Promise<Blob>((resolve) => c.toBlob((b) => resolve(b!), 'image/jpeg', 0.92));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  }, hue);
  return { name, mimeType: 'image/jpeg', buffer: Buffer.from(base64, 'base64') };
}

type Photo = { id: string; status: string; angle: string; expression: string; sessionId: string | null; archivedAt: string | null };

test.describe('Standardized photos', () => {
  test('guided set with upload, before/after, archive with reason and restore, and the /fotos module', async ({ page }) => {
    await signIn(page, DEV.owner);
    const t = await useCentro(page);
    const headers = await apiHeaders(page, t);
    const api = async <T,>(method: 'GET' | 'POST', path: string, data?: unknown): Promise<T> => {
      const r = method === 'GET' ? await page.request.get(`/v1${path}`, { headers }) : await page.request.post(`/v1${path}`, { headers, data: data ?? {} });
      expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
      return (await r.json()) as T;
    };
    // Juliana Prado has the photo consent on record (dev seed).
    const patient = (await api<{ items: { id: string; displayName: string }[] }>('GET', '/patients?q=Juliana')).items[0]!;
    const first = await api<{ id: string }>('POST', '/sessions', { patientId: patient.id, startsAt: new Date(Date.now() - 60 * 60_000).toISOString() });
    const second = await api<{ id: string }>('POST', '/sessions', { patientId: patient.id, startsAt: new Date().toISOString() });

    const capture = async (sessionId: string, shots: number, hue: number) => {
      await gotoAfterAppNavigation(page, `/pacientes/${patient.id}/fotos/nova?sessao=${sessionId}`);
      const sheet = page.getByRole('dialog', { name: 'Captura padronizada' });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole('list', { name: 'Sequência padrão' }).or(sheet.getByLabel('Sequência padrão'))).toBeVisible();
      for (let i = 0; i < shots; i++) {
        // No camera in the test browser: the file upload is the way forward (same pipeline).
        const input = page.getByTestId('photo-file').first();
        await expect(input).toBeAttached();
        await input.setInputFiles(await testJpeg(page, `shot-${i}.jpg`, hue + i * 20));
        await sheet.getByRole('button', { name: 'Usar esta foto' }).click();
        await expect(sheet.getByRole('button', { name: 'Usar esta foto' })).toHaveCount(0);
      }
      await sheet.getByRole('button', { name: 'Concluir' }).click();
      await expect(page.getByText(`Fotos salvas: ${shots}`).first()).toBeVisible();
      // Closing the sheet navigates back to the record; the next page.goto must not race it.
      await page.waitForURL((u) => !u.pathname.endsWith('/fotos/nova'));
      await expect(sheet).toHaveCount(0);
      await page.waitForLoadState('networkidle');
    };

    // First session: front, 45° left and 45° right (the required set), in the standard order.
    await capture(first.id, 3, 20);
    const firstPhotos = await api<{ items: Photo[] }>('GET', `/patients/${patient.id}/photos?sessionId=${first.id}&includeProcessing=true`);
    expect(firstPhotos.items.map((p) => p.angle).sort()).toEqual(['front', 'left_45', 'right_45']);
    // Second session: the front photo.
    await capture(second.id, 1, 200);

    // The security scan makes them available (signed URLs only from then on).
    await expect
      .poll(async () => (await api<{ items: Photo[] }>('GET', `/patients/${patient.id}/photos?sessionId=${second.id}`)).items.filter((p) => p.status === 'available').length, { timeout: 60_000 })
      .toBe(1);
    const available = await api<{ items: (Photo & { url: string })[] }>('GET', `/patients/${patient.id}/photos?sessionId=${first.id}`);
    expect(available.items.every((p) => p.url.includes('/v1/files/'))).toBeTruthy();

    // Before and after: the two sessions side by side or with the wipe slider.
    await page.goto(`/pacientes/${patient.id}/fotos/comparar?antes=${first.id}&depois=${second.id}`);
    const compare = page.getByRole('dialog', { name: 'Antes e depois' });
    await expect(compare).toBeVisible();
    await expect(compare.getByRole('slider', { name: 'Divisória entre antes e depois' })).toBeVisible();
    await compare.getByRole('radio', { name: 'Lado a lado' }).click();
    await expect(compare.getByRole('img', { name: /Antes,/ })).toBeVisible();
    await expect(compare.getByRole('img', { name: /Depois,/ })).toBeVisible();
    await compare.getByRole('tab', { name: /45° esquerda/ }).click();
    await expect(compare.getByText('Sem esta foto nesta sessão')).toBeVisible();
    await expect(compare.getByRole('link', { name: 'Evolução no Estúdio 3D' })).toHaveAttribute('href', `/estudio-3d/${patient.id}?aba=evolution`);

    // Archive with a reason (never deleted), then restore it from the archived list.
    const target = firstPhotos.items.find((p) => p.angle === 'left_45')!;
    await page.goto(`/pacientes/${patient.id}/fotos/${target.id}`);
    const viewer = page.getByRole('dialog', { name: 'Foto' });
    await viewer.getByRole('button', { name: 'Arquivar foto' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Arquivar esta foto?' });
    await confirm.getByRole('textbox', { name: /Motivo/ }).fill('Foto tremida');
    await confirm.getByRole('button', { name: 'Arquivar foto' }).click();
    await expect(page.getByText('Foto arquivada').first()).toBeVisible();
    const archived = await api<{ items: Photo[] }>('GET', `/patients/${patient.id}/photos?archived=true`);
    expect(archived.items.find((p) => p.id === target.id)?.archivedAt).toBeTruthy();

    await page.goto(`/pacientes/${patient.id}?aba=fotos`);
    await page.getByRole('switch', { name: 'Mostrar arquivadas' }).click();
    await page.getByTestId('photo-thumb').filter({ hasText: 'Arquivada' }).first().click();
    await expect(page).toHaveURL(new RegExp(`/pacientes/${patient.id}/fotos/`));
    await page.getByRole('dialog', { name: 'Foto' }).getByRole('button', { name: 'Restaurar foto' }).click();
    await expect(page.getByText('Foto restaurada').first()).toBeVisible();
    const restored = await api<Photo>('GET', `/patients/${patient.id}/photos/${target.id}`);
    expect(restored.archivedAt).toBeNull();

    // /fotos: the unit's photo sessions with the filters in the URL (kept on reload).
    await page.goto(`/fotos?paciente=${patient.id}&angulo=left_45`);
    await expect(page.getByRole('heading', { level: 1, name: 'Fotos' })).toBeVisible();
    const group = page.getByTestId('photo-group').first();
    await expect(group).toContainText(patient.displayName);
    await page.reload();
    await expect(page).toHaveURL(/angulo=left_45/);
    await page.getByRole('button', { name: 'Limpar filtros' }).click();
    await expect(page).toHaveURL(/\/fotos$/);
  });
});
