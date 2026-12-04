import { DEV, expect, signIn, test, unique } from './fixtures';
import { csrfHeaders } from './simulator';
import { studioPatient, studioWithOwnSession } from './studio';

/**
 * Build 3B · the 3D building blocks (Studio, guided capture, AR mirror) on the REAL production pages, driven with
 * Chromium's fake camera (Build 6A: these used to run on development-only previews, which production builds do not
 * serve). The Studio opens on the end-to-end stack's synthetic test patient (apps/api/scripts/seed-studio-e2e.ts);
 * the capture opens for a new patient of its own, who has not consented yet.
 */
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

test('Studio: the patient, its points, the modes in the URL', async ({ page }) => {
  await signIn(page, DEV.owner);
  const { url } = await studioWithOwnSession(page, null);
  await page.goto(url);
  // The patient's name heads the Studio (in the compact header on this width): its text, not its pixels.
  await expect(page.getByRole('heading', { level: 1, includeHidden: true })).toContainText('Paciente Estúdio 3D (teste)');
  await expect(page.getByRole('radiogroup', { name: 'Rosto' })).toBeVisible();
  await expect(page.getByText(/Smart Face Map/i).first()).toBeVisible();
  await expect(page.getByText('T1').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Planejamento' }).click();
  await expect(page).toHaveURL(/aba=planning/);
  await page.goBack();
  await expect(page).not.toHaveURL(/aba=planning/);
});

test('capture: consent first, then the camera with the face guide', async ({ page }) => {
  await signIn(page, DEV.owner);
  const { headers } = await studioPatient(page);
  const created = await page.request.post('/v1/patients', {
    headers: await csrfHeaders(page, headers),
    data: { fullName: `Captura Teste ${unique()}`, birthDate: '1991-07-02' },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const patientId = ((await created.json()) as { id: string }).id;
  const consents = async () => ((await (await page.request.get(`/v1/patients/${patientId}/consents`, { headers })).json()) as { items: { purpose: string; status?: string }[] }).items;
  expect((await consents()).some((c) => c.purpose === 'face_capture')).toBe(false);

  await page.goto(`/estudio-3d/${patientId}/fotos`);
  // Nothing opens the camera before the patient agrees on screen: the consent comes first and the camera stage
  // (mounted, so the engine can attach to it) stays hidden.
  const agree = page.getByRole('button', { name: 'Concordo e abrir a câmera' });
  await expect(agree).toBeVisible();
  const camera = page.getByLabel('Câmera com o guia do rosto');
  const streaming = () => page.evaluate(() => Boolean(document.querySelector<HTMLVideoElement>('.fc-video')?.srcObject));
  await expect(camera).toHaveClass(/fc-camera--hidden/);
  expect(await streaming()).toBe(false);
  await agree.click();
  await expect(camera).not.toHaveClass(/fc-camera--hidden/);
  await expect(camera).toBeVisible();
  await expect.poll(streaming).toBe(true);
  // The agreement is recorded on the server (law 17).
  await expect.poll(async () => (await consents()).some((c) => c.purpose === 'face_capture')).toBe(true);
});

test('AR mirror: the camera opens only on an explicit tap; the layers without a pack say "Em breve"', async ({ page }) => {
  await signIn(page, DEV.owner);
  const { patientId } = await studioPatient(page);
  await page.goto(`/espelho-ar/${patientId}`);
  await expect(page.getByText('Espelho muscular ao vivo')).toBeVisible();
  await expect(page.getByText('Em breve').first()).toBeVisible();
  await page.getByRole('button', { name: 'Abrir a câmera' }).click();
  await expect(page.getByText('Espelho muscular ao vivo')).toHaveCount(0, { timeout: 30_000 });
});
