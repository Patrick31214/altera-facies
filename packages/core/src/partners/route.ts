import { eq } from 'drizzle-orm';
import { paymentAccounts, type Tx } from '@af/db';
import type { Services } from '../actions/types';
import { AppError } from '../errors';
import { aadFor } from '../crypto/fields';
import { loadCountrySettings } from '../countries/settings';
import { normalizeEmail } from '../validators/index';

/**
 * Where the platform sends money to a person of its network (partners, affiliates, sales agents):
 * a Pix key (Asaas) where the country pays out by Pix, else a Stripe connected account. The
 * destination travels encrypted on the payout row, so the payout is sent exactly where it was
 * pointed when it was requested, even if the person changes their details afterwards.
 */
export type PayoutDestination = { kind: 'pix'; key: string; keyType: 'cpf' | 'cnpj' | 'email' | 'phone' | 'random' } | { kind: 'connected_account'; accountRef: string };

export interface PayoutHolder {
  readonly countryCode: string;
  readonly pixKeyType: 'cpf' | 'cnpj' | 'email' | 'phone' | 'random' | null;
  readonly pixKeyCiphertext: string | null;
  readonly pixKeyHint: string | null;
  readonly payoutAccountId: string | null;
  /** Additional authenticated data of the encrypted Pix key. */
  readonly pixAad: string;
}

export interface PayoutRoute {
  readonly provider: 'asaas' | 'stripe';
  readonly destination: PayoutDestination;
  readonly hint: string;
  readonly accountId: string | null;
}

/** The encrypted destination's additional authenticated data (bound to the payout row). */
export const payoutDestinationAad = (payoutId: string) => aadFor('payment_payouts', 'destination', payoutId);

/** The route for a holder, or `invalid_state` / `no_payout_method` when there is nowhere to send it. */
export async function payoutRouteOf(tx: Tx, services: Services, holder: PayoutHolder): Promise<PayoutRoute> {
  const country = await loadCountrySettings(tx, holder.countryCode);
  if (country.payoutProviders.includes('asaas') && holder.pixKeyCiphertext && holder.pixKeyType) {
    const key = await services.crypto.decrypt(holder.pixKeyCiphertext, holder.pixAad);
    return { provider: 'asaas', destination: { kind: 'pix', key, keyType: holder.pixKeyType }, hint: `Pix ${holder.pixKeyHint ?? ''}`.trim(), accountId: null };
  }
  if (country.payoutProviders.includes('stripe') && holder.payoutAccountId) {
    const [acc] = await tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, holder.payoutAccountId));
    if (acc?.providerAccountRef && acc.status === 'active' && acc.payoutsEnabled) {
      return { provider: 'stripe', destination: { kind: 'connected_account', accountRef: acc.providerAccountRef }, hint: `Stripe ${acc.providerAccountRef.slice(-6)}`, accountId: acc.id };
    }
  }
  throw new AppError('invalid_state', { details: { reason: 'no_payout_method' } });
}

/** Normalizes and checks a Pix key; null when it is not a valid key of its type. */
export function normalizePixKey(type: 'cpf' | 'cnpj' | 'email' | 'phone' | 'random', raw: string): string | null {
  const key = type === 'email' ? normalizeEmail(raw) : raw.replace(/\s/g, '');
  if (!key) return null;
  if (type === 'cpf' && !/^\d{11}$/.test(key.replace(/\D/g, ''))) return null;
  if (type === 'cnpj' && !/^\d{14}$/.test(key.replace(/\D/g, ''))) return null;
  return key;
}

/** What people see of a Pix key ("phone •••7777"). */
export const pixKeyHintOf = (type: string, key: string) => `${type} •••${key.slice(-4)}`;
