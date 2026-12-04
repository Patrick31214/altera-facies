import { DEV, expect, signIn, test } from './fixtures';

/**
 * Law 20: every screen is mobile-first. On a small phone (360 px) no page scrolls sideways and
 * the top-bar actions (notifications, profile) stay reachable.
 */
test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

const PAGES = ['/inicio', '/agenda', '/pacientes', '/mensagens', '/estoque', '/equipe', '/conta', '/conta/notificacoes', '/voz', '/emergencia', '/cuidados'];

test('clinic pages never scroll sideways on a 360 px phone', async ({ page }) => {
  await signIn(page, DEV.owner);
  for (const path of PAGES) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const isWide = (el: Element) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > vw + 1 && getComputedStyle(el).position !== 'fixed';
      };
      // The innermost offenders (wide elements without a wide child) name the cause.
      const wide = [...document.querySelectorAll<HTMLElement>('body *')]
        .filter((el) => isWide(el) && ![...el.children].some(isWide))
        .slice(0, 8)
        .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} right=${Math.round(el.getBoundingClientRect().right)}`);
      return { scroll: document.documentElement.scrollWidth, vw, wide };
    });
    expect(overflow.scroll, `${path} scrolls sideways: ${overflow.wide.join(' | ')}`).toBeLessThanOrEqual(overflow.vw);
    await expect(page.getByRole('link', { name: /notificações/i }).first(), `${path} notifications reachable`).toBeInViewport();
  }
});
