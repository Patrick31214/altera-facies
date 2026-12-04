/**
 * Prices of the paid 3D and Face AI actions, shown before the tap (law 15). The server refuses a run whose
 * confirmed price is no longer the price in force (`price_changed`, with the price in force in its details), so
 * the screen always sends the exact price it showed and updates it from such a refusal.
 */

/** One unit's price in force; null when the platform set no price (the run is then not charged). */
export type UnitPrice = { readonly amountCents: number; readonly currency: string } | null;

/** `unknown`: not read yet or unreadable (the paid button stays disabled: nobody taps a price they cannot see). */
export type PriceState = { readonly kind: 'unknown' } | { readonly kind: 'ready'; readonly price: UnitPrice };

export const UNKNOWN_PRICE: PriceState = { kind: 'unknown' };
export const readyPrice = (price: UnitPrice): PriceState => ({ kind: 'ready', price });

function isMoney(v: unknown): v is NonNullable<UnitPrice> {
  if (typeof v !== 'object' || v === null) return false;
  const m = v as Record<string, unknown>;
  return Number.isInteger(m.amountCents) && typeof m.currency === 'string';
}

/** The price in force carried by a `price_changed` refusal, or null when the error is something else. */
export function priceInForce(error: unknown): PriceState | null {
  const e = error as { code?: unknown; details?: { current?: unknown } } | null;
  if (!e || e.code !== 'price_changed' || !e.details || !('current' in e.details)) return null;
  const current = e.details.current;
  if (current === null) return readyPrice(null);
  return isMoney(current)
    ? readyPrice({ amountCents: current.amountCents, currency: current.currency })
    : null;
}

/** What a paid request sends as the confirmed price, or undefined when no price is known (do not send). */
export function confirmedPrice(state: PriceState): UnitPrice | undefined {
  return state.kind === 'ready' ? state.price : undefined;
}

/** The text next to a paid button: the amount, a generic "costs" when no price is set, or "price unavailable". */
export function priceText(
  state: PriceState,
  format: (price: NonNullable<UnitPrice>) => string,
  text: { readonly amount: (amount: string) => string; readonly generic: string; readonly unknown: string },
): string {
  if (state.kind === 'unknown') return text.unknown;
  return state.price ? text.amount(format(state.price)) : text.generic;
}
