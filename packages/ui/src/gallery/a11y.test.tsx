import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { Gallery } from './Gallery';

/**
 * Runs axe-core over the whole gallery (every component, both themes). Serious and critical violations fail.
 * `color-contrast` is disabled because jsdom cannot compute rendered colours; contrast is covered by the
 * WCAG-formula test over every token pair (src/tokens.test.ts).
 */
async function blockingViolations(context: Element | Document): Promise<string[]> {
  const results = await axe.run(context, {
    rules: { 'color-contrast': { enabled: false } },
    resultTypes: ['violations'],
  });
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.map((n) => n.target.join(' ')).join('\n  ')}`);
}

describe('accessibility (axe-core)', () => {
  it('has no serious or critical violations in the gallery', async () => {
    const { container } = render(<Gallery />);
    // Guard against an empty render: the gallery holds every component twice (both themes).
    expect(container.querySelectorAll('button').length).toBeGreaterThan(80);
    expect(container.querySelectorAll('[data-theme="theatre"]').length).toBeGreaterThan(0);
    expect(await blockingViolations(container)).toEqual([]);
  });

  it('has no serious or critical violations with a sheet open', async () => {
    // The page-level <title> and <html lang> are provided by the app's root layout.
    document.documentElement.lang = 'pt-BR';
    document.title = 'Nacre gallery';
    render(<Gallery />);
    const [openSheet] = screen.getAllByRole('button', { name: 'Abrir painel' });
    await userEvent.click(openSheet!);
    expect(screen.getByRole('dialog', { name: 'Helena Duarte' })).toBeInTheDocument();
    expect(await blockingViolations(document)).toEqual([]);
  });

  it('flags a real violation (the check is live)', async () => {
    const { container } = render(
      <div>
        <button type="button" />
      </div>,
    );
    expect((await blockingViolations(container)).some((v) => v.startsWith('button-name'))).toBe(true);
  });
});
