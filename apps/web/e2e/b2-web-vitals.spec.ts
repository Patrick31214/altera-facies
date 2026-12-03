import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/**
 * Quality bar (docs/brief/README.md): LCP < 1.8 s, INP < 200 ms, CLS < 0.05 on a mid-range
 * phone. Measured on the production build with a phone viewport and 4× CPU throttling.
 */
const LCP_MS = 1800;
const INP_MS = 200;
const CLS_MAX = 0.05;

test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2.625 });

async function throttle(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
}

/** Installs observers before any page script runs; values are read with `vitals()`. */
async function observe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __vitals: { lcp: number; cls: number; inp: number } };
    w.__vitals = { lcp: 0, cls: 0, inp: 0 };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__vitals.lcp = Math.max(w.__vitals.lcp, e.startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!e.hadRecentInput) w.__vitals.cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & { interactionId?: number })[]) if (e.interactionId) w.__vitals.inp = Math.max(w.__vitals.inp, e.duration);
    }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
  });
}

async function vitals(page: Page): Promise<{ lcp: number; cls: number; inp: number }> {
  // LCP is final once the page is idle; give late layout shifts a moment to land.
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  return page.evaluate(() => (window as unknown as { __vitals: { lcp: number; cls: number; inp: number } }).__vitals);
}

test('the sign-in page meets the Core Web Vitals budget on a mid-range phone', async ({ page }) => {
  await observe(page);
  await throttle(page);
  await page.goto('/entrar');
  await page.getByLabel('E-mail').click();
  const v = await vitals(page);
  expect(v.lcp, 'LCP').toBeLessThan(LCP_MS);
  expect(v.cls, 'CLS').toBeLessThan(CLS_MAX);
  expect(v.inp, 'INP').toBeLessThan(INP_MS);
});

test('clinic pages meet the Core Web Vitals budget on a mid-range phone', async ({ page }) => {
  await signIn(page, DEV.owner);
  await observe(page);
  await throttle(page);
  for (const path of ['/inicio', '/agenda', '/pacientes', '/mensagens', '/estoque']) {
    await page.goto(path);
    // One real interaction per page: open the notifications overlay and close it again.
    await page.getByRole('link', { name: /notificações/i }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    const v = await vitals(page);
    expect(v.lcp, `LCP ${path}`).toBeLessThan(LCP_MS);
    expect(v.cls, `CLS ${path}`).toBeLessThan(CLS_MAX);
    expect(v.inp, `INP ${path}`).toBeLessThan(INP_MS);
  }
});
