import type { Page } from '@playwright/test';
import { expect, unique, useUnit as chooseUnit } from './fixtures';
import { csrfHeaders } from './simulator';

/**
 * Build 6A · the real 3D Studio on the end-to-end stack. apps/api/scripts/seed-studio-e2e.ts gives the synthetic
 * test patient "Paciente Estúdio 3D (teste)" (Aurora Centro) two finished heads built from the face engine's
 * synthetic test head and a session with the planned toxin point T1. Each test works on a session of its own
 * (a copy of T1 on it), so tests never depend on each other or on an earlier run.
 */
export const STUDIO_PATIENT = 'Paciente Estúdio 3D (teste)';

interface Point {
  label: string;
  regionId: string;
  side: string;
  productKind: string;
  productId: string | null;
  productName: string | null;
  quantity: { value: number; unit: string };
  depth: string | null;
  targetMuscleId: string | null;
  anchor: unknown;
  reconstructionId: string | null;
}

/** The fixture patient (after choosing Aurora Centro); fails with the reason when the fixture is missing. */
export async function studioPatient(
  page: Page,
): Promise<{ patientId: string; headers: Record<string, string> }> {
  const unit = await chooseUnit(page);
  const headers = { 'x-org-id': unit.orgId, 'x-clinic-id': unit.clinicId };
  const found = (await (
    await page.request.get(`/v1/patients?q=${encodeURIComponent('Paciente Estúdio')}`, { headers })
  ).json()) as { items: { id: string; displayName: string }[] };
  const patient = found.items.find((p) => p.displayName === STUDIO_PATIENT);
  expect(
    patient,
    'the Studio fixture patient is missing: run apps/api/scripts/seed-studio-e2e.ts on this stack',
  ).toBeTruthy();
  return { patientId: patient!.id, headers };
}

/** A new scheduled session of the fixture patient with a copy of the fixture's T1; returns its Studio URL. */
export async function studioWithOwnSession(
  page: Page,
  tab: 'planning' | 'evolution' | null = 'planning',
): Promise<{ url: string; patientId: string; sessionId: string }> {
  const { patientId, headers } = await studioPatient(page);
  const studio = (await (await page.request.get(`/v1/patients/${patientId}/studio`, { headers })).json()) as {
    sessions: { id: string }[];
  };
  let t1: Point | undefined;
  for (const s of studio.sessions) {
    const pts = (await (
      await page.request.get(`/v1/sessions/${s.id}/planned-points?client=web`, { headers })
    ).json()) as Point[];
    t1 = pts.find((p) => p.label === 'T1' && p.regionId === 'glabella');
    if (t1) break;
  }
  expect(t1, 'the fixture session with T1 is missing: run apps/api/scripts/seed-studio-e2e.ts').toBeTruthy();
  const write = await csrfHeaders(page, headers);
  const created = await page.request.post('/v1/sessions', {
    headers: write,
    data: {
      patientId,
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      procedureSummary: `Sessão de teste ${unique()}`,
    },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const sessionId = ((await created.json()) as { id: string }).id;
  const point = await page.request.post(`/v1/sessions/${sessionId}/planned-points`, {
    headers: write,
    data: {
      regionId: t1!.regionId,
      side: t1!.side,
      productKind: t1!.productKind,
      productId: t1!.productId,
      quantity: t1!.quantity,
      depth: t1!.depth,
      targetMuscleId: t1!.targetMuscleId,
      anchor: t1!.anchor,
      reconstructionId: t1!.reconstructionId,
    },
  });
  expect(point.ok(), await point.text()).toBeTruthy();
  const query = new URLSearchParams({ sessao: sessionId, ...(tab ? { aba: tab } : {}) });
  return { url: `/estudio-3d/${patientId}?${query}`, patientId, sessionId };
}
