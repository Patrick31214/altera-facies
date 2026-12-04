import { expect, test } from './fixtures';

/** The portal is an installable PWA of its own (law 20): manifest, service worker, offline page. */
test('serves its own manifest, a never-cached service worker and the offline page', async ({ page, request }) => {
  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.ok()).toBeTruthy();
  const m = (await manifest.json()) as { id: string; start_url: string; display: string; icons: { purpose: string }[] };
  expect(m.id).toBe('/portal');
  expect(m.start_url).toBe('/');
  expect(m.display).toBe('standalone');
  expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);

  const sw = await request.get('/sw.js');
  expect(sw.ok()).toBeTruthy();
  expect(sw.headers()['cache-control']).toContain('no-store');

  await page.goto('/offline');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sem conexão');
  await expect(page.getByRole('link', { name: 'Tentar de novo' })).toHaveAttribute('href', '/');
});

test('health data is never indexed and the page cannot be framed', async ({ request }) => {
  const res = await request.get('/entrar');
  expect(res.headers()['x-frame-options']).toBe('DENY');
  expect(await res.text()).toContain('noindex');
});
