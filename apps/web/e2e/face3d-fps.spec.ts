import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

/**
 * Build 3B · frame times of the 3D Studio while the head turns (the "Girar 360°" turntable, which
 * renders every frame for 7 s; the viewer otherwise renders on demand). requestAnimationFrame
 * timestamps are sampled for 3 s in the page; each interval is one frame.
 *
 * Budgets:
 * - GPU (any WebGL renderer that is not a software rasteriser): 60 fps — median ≤ 16.7 ms (plus
 *   0.3 ms for the browser's 100 µs timer coarsening around a 16.67 ms vsync) and p95 ≤ 25 ms.
 * - Software rendering (SwiftShader, llvmpipe — headless CI and this development machine): the
 *   GPU budget is out of reach, so a documented software budget applies — median ≤ 100 ms
 *   (≥ 10 fps) and p95 ≤ 250 ms — which still fails a viewer that stalls or renders far more than
 *   it should. Measured on 3 Dec 2026 (headless Chromium, ANGLE → SwiftShader/Vulkan, 4 vCPU Xeon
 *   2.3 GHz shared with other jobs (load average 5–9), 1440×900, development build): median 33–50 ms,
 *   p95 50–117 ms, worst frame 50–200 ms; an idle page runs at 16.7 ms.
 *
 * /dev/estudio exists only in development builds (404 in production, like face3d-dev.spec.ts):
 * against a production build this test is skipped, never weakened. Run it against
 * `pnpm --filter @af/web dev` (PLAYWRIGHT_BASE_URL) on a machine with a GPU for the 60 fps check.
 */

interface Sample {
  readonly intervals: number[];
  readonly renderer: string;
}

/** rAF intervals over `ms` milliseconds, and the WebGL renderer the page runs on. */
async function sampleFrames(page: Page, ms: number): Promise<Sample> {
  return page.evaluate(async (duration) => {
    const gl = document.createElement('canvas').getContext('webgl2') ?? document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : String(gl?.getParameter(gl.RENDERER) ?? 'none');
    const stamps: number[] = [];
    await new Promise<void>((resolve) => {
      let start = -1;
      const tick = (t: number) => {
        if (start < 0) start = t;
        stamps.push(t);
        if (t - start < duration) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    return { intervals: stamps.slice(1).map((t, i) => t - stamps[i]!), renderer };
  }, ms);
}

const percentile = (xs: readonly number[], p: number) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};

const SOFTWARE = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i;

test('the 3D Studio turns the head at 60 fps on a GPU (documented budget under software rendering)', async ({ page }) => {
  const response = await page.goto('/dev/estudio');
  test.skip((response?.status() ?? 200) === 404, 'development previews are not served by production builds');
  const turn = page.getByRole('button', { name: 'Girar 360°' });
  // Enabled once the head is loaded and on screen.
  await expect(turn).toBeEnabled({ timeout: 60_000 });
  const canvas = page.getByTestId('studio-canvas');
  await expect(canvas).toBeVisible();
  await page.waitForTimeout(1_000);
  const before = await canvas.screenshot();

  await turn.click();
  const { intervals, renderer } = await sampleFrames(page, 3_000);
  const after = await canvas.screenshot();
  // The head really turned while we measured (not an idle page).
  expect(Buffer.compare(before, after)).not.toBe(0);
  expect(intervals.length).toBeGreaterThan(5);

  const median = percentile(intervals, 50);
  const p95 = percentile(intervals, 95);
  const software = SOFTWARE.test(renderer);
  const budget = software ? { median: 100, p95: 250 } : { median: 1000 / 60 + 0.3, p95: 25 };
  const summary = `${software ? 'software' : 'GPU'} renderer "${renderer}": ${intervals.length} frames in 3 s, median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, worst ${Math.max(...intervals).toFixed(1)} ms (budget: median ≤ ${budget.median.toFixed(1)} ms, p95 ≤ ${budget.p95} ms)`;
  test.info().annotations.push({ type: 'frame-times', description: summary });
  console.warn(summary);
  expect(median, summary).toBeLessThanOrEqual(budget.median);
  expect(p95, summary).toBeLessThanOrEqual(budget.p95);
});
