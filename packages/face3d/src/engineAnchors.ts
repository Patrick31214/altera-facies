import type { LocalizedLabel, Vec3 } from './types';

/**
 * The face engine's `anatomy/anchors.json` (only when a licensed anatomy pack is installed):
 * `{"estimated": true, "labelKey": "label.anatomy_estimated", "anchors": [{"id", "layer", "structure", "label",
 * "technique", "riskLevel", "position", "surfacePoint", "depthMm"}]}`.
 */

export type RiskLevel = 'low' | 'medium' | 'high';

export interface EngineAnchor {
  readonly id: string;
  readonly layer: string;
  readonly structure: string;
  readonly label: LocalizedLabel;
  readonly technique: string | null;
  readonly riskLevel: RiskLevel | null;
  /** The anchor itself (below the skin), metres. */
  readonly position: Vec3;
  /** Closest point on the skin, metres. */
  readonly surfacePoint: Vec3;
  readonly depthMm: number;
}

export interface EngineAnchorsFile {
  readonly estimated: boolean;
  readonly anchors: readonly EngineAnchor[];
}

export class AnchorsFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnchorsFileError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function vec3(value: unknown, what: string): Vec3 {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    throw new AnchorsFileError(`${what} must be three finite numbers`);
  }
  return [value[0] as number, value[1] as number, value[2] as number];
}

const RISK: readonly string[] = ['low', 'medium', 'high'];

export function parseAnchorsFile(document: unknown): EngineAnchorsFile {
  if (!isRecord(document) || !Array.isArray(document.anchors)) {
    throw new AnchorsFileError('anchors.json must hold an anchors array');
  }
  const anchors = (document.anchors as unknown[]).map((entry, i): EngineAnchor => {
    if (!isRecord(entry)) throw new AnchorsFileError(`anchor ${i} is not an object`);
    for (const key of ['id', 'layer', 'structure'] as const) {
      if (typeof entry[key] !== 'string' || entry[key] === '') {
        throw new AnchorsFileError(`anchor ${i} needs a string ${key}`);
      }
    }
    const label = entry.label;
    if (!isRecord(label) || typeof label['pt-BR'] !== 'string') {
      throw new AnchorsFileError(`anchor ${i} needs a pt-BR label`);
    }
    const depthMm = entry.depthMm;
    if (typeof depthMm !== 'number' || !Number.isFinite(depthMm) || depthMm < 0) {
      throw new AnchorsFileError(`anchor ${i} needs a non-negative depthMm`);
    }
    const risk = entry.riskLevel;
    return {
      id: entry.id as string,
      layer: entry.layer as string,
      structure: entry.structure as string,
      label: label as LocalizedLabel,
      technique: typeof entry.technique === 'string' && entry.technique !== '' ? entry.technique : null,
      riskLevel: typeof risk === 'string' && RISK.includes(risk) ? (risk as RiskLevel) : null,
      position: vec3(entry.position, `anchor ${i} position`),
      surfacePoint: vec3(entry.surfacePoint, `anchor ${i} surfacePoint`),
      depthMm,
    };
  });
  // Projections are estimated unless the file explicitly says otherwise.
  return { estimated: document.estimated !== false, anchors };
}
