import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/** Selects Clínica Aurora · Aurora Centro (the unit the seeds fill). */
async function useCentro(page: Page) {
  const res = await page.request.get('/v1/auth/session');
  expect(res.ok()).toBeTruthy();
  const session = (await res.json()) as { memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[] };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinicId = m.clinics.find((c) => c.name === 'Aurora Centro')!.id;
  const url = new URL(page.url());
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: url.hostname, path: '/' },
  ]);
}

test.describe('Daily Briefing (Início)', () => {
  test('shows today’s agenda and the alerts; every item opens its exact place over the page', async ({ page }) => {
    await signIn(page, DEV.owner);
    await useCentro(page);
    await page.goto('/inicio');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Marina');
    await expect(page.getByText(/atendimentos · Aurora Centro/)).toBeVisible();

    const agenda = page.getByRole('region', { name: /Agenda de hoje/ });
    await expect(agenda).toBeVisible();
    // The clinical seed books Helena Duarte today with Dr. Rafael for toxin (other specs may book her too).
    const helena = agenda.getByRole('link', { name: /Helena Duarte/ }).filter({ hasText: 'Toxina' }).first();
    await expect(helena).toBeVisible();
    await helena.click();
    await expect(page).toHaveURL(/\/agenda\/consultas\/[0-9a-f-]{36}/);
    await expect(page.getByRole('dialog', { name: 'Helena Duarte' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/inicio$/);

    // The seeded cancellation is a freed slot that a waitlisted patient fits.
    const alerts = page.getByRole('region', { name: /Alertas/ });
    const freed = alerts.getByRole('link', { name: /na lista de espera/ });
    await expect(freed).toBeVisible();
    await freed.click();
    await expect(page).toHaveURL(/\/agenda\/lista-de-espera\?vaga=[0-9a-f-]{36}/);
    const sheet = page.getByRole('dialog', { name: 'Lista de espera' });
    await expect(sheet.getByText(/Horário liberado/)).toBeVisible();
    await expect(sheet.getByText('Rodrigo Alves').first()).toBeVisible();
    // A person books it (nothing is booked by itself).
    await sheet.getByRole('button', { name: 'Encaixar neste horário' }).first().click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  });

  test('the briefing API merges the sources by severity', async ({ page }) => {
    await signIn(page, DEV.owner);
    await useCentro(page);
    const session = (await (await page.request.get('/v1/auth/session')).json()) as { memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[] };
    const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
    const clinicId = m.clinics.find((c) => c.name === 'Aurora Centro')!.id;
    const res = await page.request.get(`/v1/clinics/${clinicId}/briefing`, { headers: { 'x-org-id': m.organizationId, 'x-clinic-id': clinicId } });
    expect(res.ok()).toBeTruthy();
    const body = (await res.json()) as { items: { severity: string; href: string }[]; sources: { key: string }[] };
    expect(body.sources.map((s) => s.key)).toEqual(expect.arrayContaining(['agenda', 'clinical']));
    const rank = { urgent: 0, attention: 1, info: 2 } as Record<string, number>;
    const ranks = body.items.map((i) => rank[i.severity]!);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(body.items.every((i) => i.href.startsWith('/'))).toBe(true);
  });
});
