import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { stockSettings, type Tx } from '@af/db';
import { iso } from '../shared';

/** Shared shapes and helpers of Smart Stock & Purchase. */
export const TAGS = ['stock', 'purchasing'];

export const zCurrency = () => z.string().regex(/^[A-Z]{3}$/);
export const zMoney = () =>
  z.object({ amountCents: z.number().int().min(0).max(100_000_000_000), currency: zCurrency() });
export const zMoneyOut = z.object({ amountCents: z.number().int(), currency: z.string() });
export const zDate = () =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(
      (s) =>
        !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
        new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s,
      'validation.date',
    );

export const money = (cents: number | null, currency: string | null) =>
  cents !== null && currency ? { amountCents: cents, currency } : null;
export const isoN = (d: Date | null | undefined) => (d ? iso(d) : null);

export interface StockSettingsValue {
  readonly hyaluronidaseGuardianId: string | null;
  readonly escalationMinutes: number;
  readonly expiryAlertDays: number[];
  readonly forecastWindowDays: number;
  readonly safetyDays: number;
  readonly reviewDays: number;
  readonly defaultLeadTimeDays: number;
}

export const DEFAULT_SETTINGS: StockSettingsValue = {
  hyaluronidaseGuardianId: null,
  escalationMinutes: 60,
  expiryAlertDays: [90, 60, 30],
  forecastWindowDays: 90,
  safetyDays: 7,
  reviewDays: 30,
  defaultLeadTimeDays: 7,
};

/** The unit's stock settings (defaults when never saved). */
export async function loadSettings(
  tx: Tx,
  clinicId: string,
): Promise<StockSettingsValue & { id: string | null }> {
  const [s] = await tx
    .select()
    .from(stockSettings)
    .where(and(eq(stockSettings.clinicId, clinicId), isNull(stockSettings.deletedAt)));
  if (!s) return { id: null, ...DEFAULT_SETTINGS };
  return {
    id: s.id,
    hyaluronidaseGuardianId: s.hyaluronidaseGuardianId,
    escalationMinutes: s.escalationMinutes,
    expiryAlertDays: [...s.expiryAlertDays].sort((a, b) => b - a),
    forecastWindowDays: s.forecastWindowDays,
    safetyDays: s.safetyDays,
    reviewDays: s.reviewDays,
    defaultLeadTimeDays: s.defaultLeadTimeDays,
  };
}

/** Products made of hyaluronic acid (fillers, HA skinboosters): where they are stocked, hyaluronidase is mandatory. */
export function isHyaluronicAcidProduct(p: { kind: string; substances: readonly string[] }): boolean {
  return p.kind === 'filler' || p.substances.includes('hyaluronic_acid');
}

/** Exact page links (law 13). */
export const HREF = {
  overview: '/estoque',
  hyaluronidase: '/estoque?secao=hialuronidase',
  lot: (id: string) => `/estoque/lotes/${id}`,
  product: (id: string) => `/estoque/produtos/${id}`,
  order: (id: string) => `/estoque/pedidos/${id}`,
  suggestion: (id: string) => `/estoque/sugestoes/${id}`,
  expiring: (days: number) => `/estoque?aba=lotes&validade=${days}`,
  expired: '/estoque?aba=lotes&validade=vencidos',
  belowMinimum: '/estoque?status=abaixo-do-minimo',
  alerts: '/estoque?aba=alertas',
} as const;
