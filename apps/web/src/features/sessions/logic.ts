import { TRACKED_KINDS, type ChecklistPhase, type ClinicalRecord, type ProductKind, type RecordApplication, type SessionStatus, type Side, type StockLot, type StockUnit, type TemplateItem } from './types';

/** Pure rules of the session screen (unit-tested): checklist, status steps, lots and applications. */

// ── Clinical Checklist ───────────────────────────────────────────────────────────────────────────
export interface SavedChecklistItem {
  readonly key: string;
  readonly done: boolean;
  readonly note?: string | null;
  readonly by?: string | null;
  readonly at?: string | null;
}

export interface ChecklistRow {
  readonly key: string;
  /** The clinic's own text; null for built-in items (translated from the key). */
  readonly label: string | null;
  readonly builtin: boolean;
  readonly required: boolean;
  readonly done: boolean;
  readonly note: string;
  readonly by: string | null;
  readonly at: string | null;
  /** Saved under an earlier template: kept and shown so nothing recorded disappears. */
  readonly extra: boolean;
}

/** The items saved for a phase (the session's checklist carries them under `checklist_<phase>`). */
export function savedItems(checklist: Record<string, unknown>, phase: ChecklistPhase): SavedChecklistItem[] {
  const block = checklist[`checklist_${phase}`];
  if (!block || typeof block !== 'object' || !('items' in block) || !Array.isArray(block.items)) return [];
  return block.items.filter((i): i is SavedChecklistItem => !!i && typeof i === 'object' && typeof (i as SavedChecklistItem).key === 'string');
}

/** The rows of a phase: the template's items (in order) with what was saved, then saved items no longer in it. */
export function checklistRows(template: readonly TemplateItem[], checklist: Record<string, unknown>, phase: ChecklistPhase): ChecklistRow[] {
  const saved = new Map(savedItems(checklist, phase).map((i) => [i.key, i]));
  const rows: ChecklistRow[] = template
    .filter((i) => i.phase === phase)
    .sort((a, b) => a.position - b.position)
    .map((i) => {
      const s = saved.get(i.key);
      saved.delete(i.key);
      return { key: i.key, label: i.label, builtin: i.builtin, required: i.required, done: s?.done ?? false, note: s?.note ?? '', by: s?.by ?? null, at: s?.at ?? null, extra: false };
    });
  for (const s of saved.values()) rows.push({ key: s.key, label: null, builtin: false, required: false, done: s.done, note: s.note ?? '', by: s.by ?? null, at: s.at ?? null, extra: true });
  return rows;
}

export function phaseProgress(rows: readonly ChecklistRow[]): { done: number; total: number } {
  return { done: rows.filter((r) => r.done).length, total: rows.length };
}

/** Required items not done yet (completing the session warns about them). */
export function missingRequired(rows: readonly ChecklistRow[]): ChecklistRow[] {
  return rows.filter((r) => r.required && !r.done);
}

/** The body of `PUT /sessions/{id}/checklist` for one phase. */
export function checklistPayload(rows: readonly ChecklistRow[]): { key: string; done: boolean; note: string | null }[] {
  return rows.map((r) => ({ key: r.key, done: r.done, note: r.note.trim() ? r.note.trim().slice(0, 500) : null }));
}

/** The phase the session is in (where the checklist opens). */
export function currentPhase(status: SessionStatus): ChecklistPhase {
  return status === 'in_progress' ? 'during' : status === 'completed' ? 'after' : 'before';
}

// ── Status ───────────────────────────────────────────────────────────────────────────────────────
/** The steps the server allows from each status (same table as `sessions.status`). */
export const NEXT_STATUS: Readonly<Record<SessionStatus, readonly Exclude<SessionStatus, 'scheduled'>[]>> = {
  scheduled: ['in_progress', 'no_show', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
};

/** Steps that need a reason (recorded in the audit). */
export const STATUS_NEEDS_REASON: ReadonlySet<SessionStatus> = new Set(['cancelled', 'no_show']);

// ── Lots ─────────────────────────────────────────────────────────────────────────────────────────
export type LotProblem = 'lot_required' | 'lot_expired' | 'lot_unavailable' | 'insufficient' | 'unit_mismatch' | 'quantity_required' | 'region_required';

/** A lot is usable when active, not expired and not empty. */
export function lotUsable(lot: Pick<StockLot, 'status' | 'expired' | 'remaining'>): boolean {
  return lot.status === 'active' && !lot.expired && lot.remaining.value > 0;
}

/** The lots offered for a product kind: usable ones first in FEFO order (soonest expiry), then the refused ones. */
export function lotChoices(lots: readonly StockLot[], kind: ProductKind): StockLot[] {
  return lots
    .filter((l) => l.productKind === kind)
    .sort((a, b) => Number(lotUsable(b)) - Number(lotUsable(a)) || a.expiresOn.localeCompare(b.expiresOn) || a.code.localeCompare(b.code));
}

/** Quantity of one package of a lot (`vial` applications are converted with it, as the server does). */
export function perPackage(lot: Pick<StockLot, 'quantityReceived' | 'packagesReceived'>): number {
  return lot.packagesReceived > 0 ? lot.quantityReceived / lot.packagesReceived : 1;
}

/** The amount an application takes from a lot, in the lot's unit (null when the units do not convert). */
export function amountFromLot(lot: Pick<StockLot, 'remaining' | 'quantityReceived' | 'packagesReceived'>, quantity: number, unit: StockUnit): number | null {
  if (unit === lot.remaining.unit) return quantity;
  if (unit === 'vial') return quantity * perPackage(lot);
  return null;
}

// ── Applications (the record draft) ──────────────────────────────────────────────────────────────
export interface ApplicationDraft {
  readonly id: string;
  readonly productKind: ProductKind;
  readonly productName: string;
  readonly lotId: string | null;
  readonly lotCode: string;
  readonly productId: string | null;
  readonly regionId: string;
  readonly side: Side;
  readonly quantity: number | null;
  readonly unit: StockUnit;
  readonly depth: string;
  readonly technique: string;
}

export const DEFAULT_UNIT: Readonly<Record<ProductKind, StockUnit>> = {
  toxin: 'U',
  filler: 'ml',
  biostimulator: 'ml',
  skinbooster: 'ml',
  hyaluronidase: 'vial',
  anesthetic: 'ml',
  other: 'ml',
};

export function newApplication(id: string, kind: ProductKind = 'filler'): ApplicationDraft {
  return { id, productKind: kind, productName: '', lotId: null, lotCode: '', productId: null, regionId: '', side: 'midline', quantity: null, unit: DEFAULT_UNIT[kind], depth: '', technique: '' };
}

export function fromRecordApplication(a: RecordApplication, lots: readonly StockLot[]): ApplicationDraft {
  const lot = a.lotId ? lots.find((l) => l.id === a.lotId) : undefined;
  return {
    id: a.id,
    productKind: a.productKind,
    productName: a.productName ?? '',
    lotId: lot?.id ?? a.lotId,
    lotCode: a.lotCode ?? '',
    productId: a.productId,
    regionId: a.regionId,
    side: a.side,
    quantity: a.quantity,
    unit: a.unit,
    depth: a.depth ?? '',
    technique: a.technique ?? '',
  };
}

/** Chooses a lot: the product comes with it (and the unit follows the lot when it did not fit). */
export function withLot(d: ApplicationDraft, lot: StockLot | null): ApplicationDraft {
  if (!lot) return { ...d, lotId: null, lotCode: '', productId: null };
  const unit = d.unit === lot.remaining.unit || d.unit === 'vial' ? d.unit : lot.remaining.unit;
  return { ...d, lotId: lot.id, lotCode: lot.code, productId: lot.productId, productName: lot.productName, productKind: lot.productKind, unit };
}

/** Problems of one application before it is sent (the server checks the same and more). */
export function applicationProblems(d: ApplicationDraft, lot: StockLot | undefined): LotProblem[] {
  const out: LotProblem[] = [];
  if (!d.regionId) out.push('region_required');
  if (d.quantity === null || !(d.quantity > 0)) out.push('quantity_required');
  if (TRACKED_KINDS.has(d.productKind) && !d.lotCode.trim()) out.push('lot_required');
  if (lot) {
    if (lot.expired) out.push('lot_expired');
    else if (lot.status !== 'active' || lot.remaining.value <= 0) out.push('lot_unavailable');
    if (d.quantity !== null && d.quantity > 0) {
      const amount = amountFromLot(lot, d.quantity, d.unit);
      if (amount === null) out.push('unit_mismatch');
      else if (amount > lot.remaining.value + 1e-9) out.push('insufficient');
    }
  }
  return out;
}

/** The API's application (the iPhone app's ClinicalRecordDraft shape). */
export function applicationPayload(d: ApplicationDraft) {
  const code = d.lotCode.trim();
  return {
    id: d.id,
    productKind: d.productKind,
    ...(d.productName.trim() ? { productName: d.productName.trim() } : {}),
    region: { id: d.regionId, side: d.side },
    quantity: { value: d.quantity ?? 0, unit: d.unit },
    lot: code ? { code, ...(d.productId ? { productId: d.productId } : {}) } : null,
    ...(d.depth.trim() ? { depth: d.depth.trim() } : {}),
    ...(d.technique.trim() ? { technique: d.technique.trim() } : {}),
  };
}

/** Intercurrences typed one per line. */
export function intercurrenceLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((l) => l.slice(0, 500));
}

// ── Summaries ────────────────────────────────────────────────────────────────────────────────────
export interface ProductLine {
  readonly productKind: ProductKind;
  readonly productName: string | null;
  readonly lotCode: string | null;
  readonly quantity: number;
  readonly unit: StockUnit;
}

/** "Toxina 15 U (lote TX-88A1) · AH 1,2 ml (lote AH-23F9)": quantities summed per product, lot and unit. */
export function productLines(record: Pick<ClinicalRecord, 'applications'>): ProductLine[] {
  const by = new Map<string, ProductLine>();
  for (const a of record.applications) {
    const key = `${a.productKind}|${a.productName ?? ''}|${a.lotCode ?? ''}|${a.unit}`;
    const prev = by.get(key);
    by.set(key, { productKind: a.productKind, productName: a.productName, lotCode: a.lotCode, unit: a.unit, quantity: Math.round(((prev?.quantity ?? 0) + a.quantity) * 1000) / 1000 });
  }
  return [...by.values()];
}

/** Distinct regions of a record, in order of application. */
export function recordRegions(record: Pick<ClinicalRecord, 'applications'>): string[] {
  return [...new Set(record.applications.map((a) => a.regionId))];
}

/** Whether a session involves fillers (hyaluronidase must be at hand). */
export function involvesFiller(safetyFiller: boolean, drafts: readonly Pick<ApplicationDraft, 'productKind'>[]): boolean {
  return safetyFiller || drafts.some((d) => d.productKind === 'filler');
}

/** The state of a session's clinical record: being written, or signed (and only amendable). */
export type SessionRecordState = 'draft' | 'signed';

/** Per session, the state of its records: a draft anywhere means it still needs signing. */
export function recordStates(records: readonly { readonly sessionId: string | null; readonly status: SessionRecordState }[]): Map<string, SessionRecordState> {
  const out = new Map<string, SessionRecordState>();
  for (const r of records) {
    if (!r.sessionId) continue;
    if (r.status === 'draft') out.set(r.sessionId, 'draft');
    else if (!out.has(r.sessionId)) out.set(r.sessionId, 'signed');
  }
  return out;
}
