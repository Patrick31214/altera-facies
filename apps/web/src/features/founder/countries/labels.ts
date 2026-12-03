/* Country display helpers shared by the countries list and the country overlay. */

const PROVIDER_NAMES: Record<string, string> = { stripe: 'Stripe', asaas: 'Asaas', pagarme: 'Pagar.me', mercadopago: 'Mercado Pago' };
export const providerName = (id: string) => PROVIDER_NAMES[id] ?? id;

/** Regional-indicator flag of an ISO 3166-1 code (decorative). */
export function flagOf(code: string): string {
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
