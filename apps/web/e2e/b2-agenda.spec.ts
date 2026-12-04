import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/** Selects Clínica Aurora · Aurora Centro (the unit the agenda seed fills) and returns its ids. */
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

async function apiHeaders(page: Page, t: { orgId: string; clinicId: string }) {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(csrf), 'x-org-id': t.orgId, 'x-clinic-id': t.clinicId, 'content-type': 'application/json' };
}

/** A local date in São Paulo (the seeded units' time zone), `offset` days from today. */
const spDate = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + offset * 86_400_000));
const spInstant = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-03:00`).toISOString();
const spTime = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

/** Drags a grid block vertically by `dy` pixels with a mouse (1 minute = 1.2 px). */
async function dragBlock(page: Page, testId: string, dy: number) {
  const block = page.getByTestId(testId);
  await block.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = (await block.boundingBox())!;
  // Grab near the left edge (toasts sit on the right).
  const x = box.x + 16;
  const y = box.y + Math.min(12, box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(x, y + (dy * i) / 6);
  await page.mouse.up();
}

test.describe('Agenda', () => {
  // Day 3 ahead is free of seeded appointments for Dra. Marina.
  const day = spDate(3);

  test('books an appointment, reports a conflict, and drags to reschedule (conflicts checked on the server)', async ({ page }) => {
    await signIn(page, DEV.owner);
    const t = await useCentro(page);
    await page.goto(`/agenda?dia=${day}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Agenda');

    // Book through the overlay (its own URL, over the agenda).
    await page.getByRole('link', { name: 'Nova consulta' }).first().click();
    await expect(page).toHaveURL(/\/agenda\/nova/);
    const sheet = page.getByRole('dialog', { name: 'Nova consulta' });
    await expect(sheet).toBeVisible();
    await sheet.getByLabel('Buscar paciente pelo nome').fill('Fernanda');
    await sheet.getByRole('button', { name: 'Fernanda Lima' }).click();
    await sheet.getByRole('textbox', { name: /^Horário/ }).fill('16:30');
    await sheet.getByRole('button', { name: 'Agendar', exact: true }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/agenda\\?dia=${day}`));

    const list = async () =>
      (await (await page.request.get(`/v1/agenda/clinics/${t.clinicId}/appointments?from=${day}&to=${day}`, { headers: await apiHeaders(page, t) })).json()) as { items: { id: string; startsAt: string; patient: { displayName: string }; version: string }[] };
    const booked = (await list()).items.find((a) => a.patient.displayName === 'Fernanda Lima')!;
    expect(spTime(booked.startsAt)).toBe('16:30');
    const block = page.getByTestId(`agenda-block-${booked.id}`);
    await expect(block).toBeVisible();
    await expect(block).toContainText('Fernanda Lima');

    // The same professional at the same time: the server refuses with the conflict, shown in the form.
    await page.getByRole('link', { name: 'Nova consulta' }).first().click();
    const again = page.getByRole('dialog', { name: 'Nova consulta' });
    await again.getByLabel('Buscar paciente pelo nome').fill('Helena');
    await again.getByRole('button', { name: 'Helena Duarte' }).click();
    await again.getByRole('textbox', { name: /^Horário/ }).fill('16:30');
    await again.getByRole('button', { name: 'Agendar', exact: true }).click();
    await expect(again.getByText('Conflito de agenda')).toBeVisible();
    await expect(again.getByText(/O profissional já tem consulta/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(new RegExp(`/agenda\\?dia=${day}`));

    // Drag 30 minutes later: saved, the block shows the new time.
    await dragBlock(page, `agenda-block-${booked.id}`, 36);
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
    await expect.poll(async () => spTime((await list()).items.find((a) => a.id === booked.id)!.startsAt)).toBe('17:00');
    await expect(page.getByTestId(`agenda-block-${booked.id}`)).toContainText('17:00');

    // Another appointment right after it; dragging onto it is refused and the block returns.
    const helena = await page.request.post('/v1/agenda/appointments', {
      headers: await apiHeaders(page, t),
      data: { patientId: (await (await page.request.get('/v1/patients?q=Helena', { headers: await apiHeaders(page, t) })).json()).items[0].id, professionalId: t.userId, startsAt: spInstant(day, '17:30'), durationMinutes: 30, allowOutsideHours: true },
    });
    expect(helena.status()).toBe(201);
    await page.reload();
    await dragBlock(page, `agenda-block-${booked.id}`, 36);
    await expect(page.locator('.af-toast__title').getByText(/Não foi possível remarcar: há \d+ conflito/)).toBeVisible();
    await expect.poll(async () => spTime((await list()).items.find((a) => a.id === booked.id)!.startsAt)).toBe('17:00');
    await expect(page.getByTestId(`agenda-block-${booked.id}`)).toContainText('17:00');
  });

  test('opens an appointment over the agenda, records arrival, cancels with a reason and restores', async ({ page }) => {
    await signIn(page, DEV.owner);
    const t = await useCentro(page);
    const patients = (await (await page.request.get('/v1/patients?q=Camila', { headers: await apiHeaders(page, t) })).json()) as { items: { id: string }[] };
    const res = await page.request.post('/v1/agenda/appointments', { headers: await apiHeaders(page, t), data: { patientId: patients.items[0]!.id, professionalId: t.userId, startsAt: spInstant(day, '08:15'), durationMinutes: 30, allowOutsideHours: true } });
    expect(res.status()).toBe(201);
    const appt = (await res.json()) as { id: string };
    await page.goto(`/agenda?dia=${day}&vista=semana`);
    await page.getByTestId(`agenda-block-${appt.id}`).click();
    await expect(page).toHaveURL(new RegExp(`/agenda/consultas/${appt.id}`));
    const sheet = page.getByRole('dialog', { name: 'Camila Torres' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Confirmou por telefone' }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
    await expect(sheet.getByText('confirmado', { exact: true })).toBeVisible();

    await sheet.getByRole('button', { name: 'Cancelar consulta' }).click();
    await sheet.getByLabel('Motivo').fill('Paciente pediu para desmarcar');
    await sheet.getByRole('button', { name: 'Cancelar consulta' }).last().click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
    // Back exactly where we were: the week view.
    await expect(page).toHaveURL(/vista=semana/);
    await page.goto(`/agenda/consultas/${appt.id}`);
    const again = page.getByRole('dialog', { name: 'Camila Torres' });
    await expect(again.getByText(/Cancelada em/)).toBeVisible();
    await again.getByRole('button', { name: 'Restaurar consulta' }).click();
    await expect(page.getByText('Alterações salvas').first()).toBeVisible();
  });
});
