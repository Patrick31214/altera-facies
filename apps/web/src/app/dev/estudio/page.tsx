import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { anchorFromPoint, readHeadGlb, type ModelMesh } from '@af/face3d';
import { notFound } from 'next/navigation';
import type { PlannedPointView, ProductKind, QuantityUnit, SurfaceAnchor } from '@/features/face3d/model';
import { DevStudio, type DevSeed } from './DevStudio';

export const metadata = { title: 'Estúdio 3D · pré-visualização de desenvolvimento' };
export const dynamic = 'force-dynamic';

/**
 * Development only (404 in production): the 3D Face Studio on the face engine's synthetic test head, with an
 * in-memory DEVELOPMENT SEED (points, products, timeline, an evolution field). Used by end-to-end tests.
 */
export default async function DevStudioPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <DevStudio seed={await developmentSeed()} />;
}

/** Front-most surface point near (x, y) on the head (metres), as a surface anchor. */
function frontAnchor(mesh: ModelMesh, x: number, y: number, depthMm: number): SurfaceAnchor {
  let best = -1;
  let bestZ = -Infinity;
  for (let v = 0; v < mesh.vertexCount; v++) {
    const dx = mesh.positions[v * 3]! - x;
    const dy = mesh.positions[v * 3 + 1]! - y;
    const z = mesh.positions[v * 3 + 2]!;
    if (dx * dx + dy * dy < 0.006 ** 2 && z > bestZ) {
      bestZ = z;
      best = v;
    }
  }
  const z = best >= 0 ? bestZ : 0.1;
  const found = anchorFromPoint(mesh, [x, y, z], depthMm);
  if (!found) throw new Error('the development head has no surface');
  return found.anchor;
}

interface SeedPoint {
  id: string;
  label: string;
  regionId: string;
  kind: ProductKind;
  product: string;
  value: number;
  unit: QuantityUnit;
  depth: string;
  muscle: string | null;
  lot: string | null;
  at: [number, number];
  depthMm: number;
}

async function developmentSeed(): Promise<DevSeed> {
  const bytes = await readFile(path.join(process.cwd(), 'e2e/fixtures/face3d/synthetic_head.glb'));
  const { mesh } = await readHeadGlb(bytes);
  // Head-relative placement of the seed points (development data on a synthetic head, not anatomy).
  let minY = Infinity;
  let maxY = -Infinity;
  for (let v = 0; v < mesh.vertexCount; v++) {
    minY = Math.min(minY, mesh.positions[v * 3 + 1]!);
    maxY = Math.max(maxY, mesh.positions[v * 3 + 1]!);
  }
  const h = maxY - minY;
  const at = (fx: number, fy: number): [number, number] => [fx * h, minY + fy * h];
  const seedPoints: SeedPoint[] = [
    {
      id: 'dev-t1',
      label: 'T1',
      regionId: 'glabella',
      kind: 'toxin',
      product: 'Toxina A',
      value: 4,
      unit: 'U',
      depth: 'intramuscular',
      muscle: 'procerus',
      lot: 'TX-88A1',
      at: at(0, 0.66),
      depthMm: 4,
    },
    {
      id: 'dev-t2',
      label: 'T2',
      regionId: 'brow_left',
      kind: 'toxin',
      product: 'Toxina A',
      value: 4,
      unit: 'U',
      depth: 'intramuscular',
      muscle: 'corrugator_left',
      lot: 'TX-88A1',
      at: at(0.09, 0.68),
      depthMm: 4,
    },
    {
      id: 'dev-t3',
      label: 'T3',
      regionId: 'forehead',
      kind: 'toxin',
      product: 'Toxina A',
      value: 2,
      unit: 'U',
      depth: 'superficial',
      muscle: 'frontalis',
      lot: 'TX-88A1',
      at: at(0.12, 0.8),
      depthMm: 2,
    },
    {
      id: 'dev-f1',
      label: 'F1',
      regionId: 'upper_lip',
      kind: 'filler',
      product: 'AH',
      value: 0.4,
      unit: 'ml',
      depth: 'submucoso',
      muscle: null,
      lot: 'AH-23F9',
      at: at(0, 0.3),
      depthMm: 3,
    },
    {
      id: 'dev-f2',
      label: 'F2',
      regionId: 'cheek_left',
      kind: 'filler',
      product: 'AH',
      value: 0.5,
      unit: 'ml',
      depth: 'supraperiosteal',
      muscle: null,
      lot: 'AH-23F9',
      at: at(0.2, 0.47),
      depthMm: 6,
    },
    {
      id: 'dev-f3',
      label: 'F3',
      regionId: 'chin',
      kind: 'filler',
      product: 'AH',
      value: 0.3,
      unit: 'ml',
      depth: 'supraperiosteal',
      muscle: null,
      lot: null,
      at: at(0, 0.14),
      depthMm: 6,
    },
  ];
  const points: PlannedPointView[] = seedPoints.map((p) => ({
    id: p.id,
    label: p.label,
    regionId: p.regionId,
    productKind: p.kind,
    productName: p.product,
    quantity: { value: p.value, unit: p.unit },
    depth: p.depth,
    technique: null,
    lotCode: p.lot,
    anchor: frontAnchor(mesh, p.at[0], p.at[1], p.depthMm),
    targetMuscleId: p.muscle,
    status: 'planned',
  }));
  // Evolution field of the seed: a smooth +0.9 mm gain around the chin point and −0.4 mm at the left cheek.
  const bump = (cx: number, cy: number, sigma: number, peak: number, v: number) => {
    const dx = mesh.positions[v * 3]! - cx;
    const dy = mesh.positions[v * 3 + 1]! - cy;
    return peak * Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
  };
  const perVertexMm: number[] = [];
  const chin = at(0, 0.14);
  const cheek = at(0.2, 0.47);
  for (let v = 0; v < mesh.vertexCount; v++) {
    const front = mesh.normals[v * 3 + 2]! > 0.2 ? 1 : 0;
    perVertexMm.push(
      Math.round(
        front * (bump(chin[0], chin[1], 0.012, 0.9, v) + bump(cheek[0], cheek[1], 0.015, -0.4, v)) * 1000,
      ) / 1000,
    );
  }
  return { points, perVertexMm };
}
