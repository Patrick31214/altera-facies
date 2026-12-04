/**
 * The payment providers the platform integrates, where they operate and what each one does.
 * The Founder picks, per country and purpose, which of the available providers are used
 * (country_settings). Adapters live next to this file (stripe.ts, asaas.ts, pagarme.ts, mercadopago.ts).
 */
export const PROVIDER_IDS = ['stripe', 'asaas', 'pagarme', 'mercadopago'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export type ProviderPurpose = 'subscriptions' | 'clinic' | 'payouts';
export type MethodKind = 'card' | 'pix' | 'boleto' | 'debit' | 'bank_transfer';

export interface ProviderDefinition {
  readonly id: ProviderId;
  readonly name: string;
  /** ISO 3166-1 countries where an account (the platform's or a clinic's) can be opened. */
  readonly countries: readonly string[];
  readonly purposes: readonly ProviderPurpose[];
  /** Payment methods by country ('*' = every supported country). */
  readonly methods: Readonly<Record<string, readonly MethodKind[]>>;
  /** Maximum card installments by country (1 = none). */
  readonly installments: Readonly<Record<string, number>>;
  /** How a clinic connects its own receiving account. */
  readonly clinicOnboarding: 'hosted_kyc' | 'oauth' | 'api_kyc';
}

/** Stripe account countries (Stripe Connect and Billing). */
const STRIPE_COUNTRIES = [
  'AE', 'AT', 'AU', 'BE', 'BG', 'BR', 'CA', 'CH', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GI', 'GR', 'HK',
  'HR', 'HU', 'IE', 'IN', 'IT', 'JP', 'LI', 'LT', 'LU', 'LV', 'MT', 'MX', 'MY', 'NL', 'NO', 'NZ', 'PL', 'PT', 'RO', 'SE',
  'SG', 'SI', 'SK', 'TH', 'US',
] as const;

const MERCADO_PAGO_COUNTRIES = ['AR', 'BR', 'CL', 'CO', 'MX', 'PE', 'UY'] as const;

export const PROVIDERS: readonly ProviderDefinition[] = [
  {
    id: 'stripe',
    name: 'Stripe',
    countries: STRIPE_COUNTRIES,
    purposes: ['subscriptions', 'clinic', 'payouts'],
    methods: { '*': ['card'], BR: ['card', 'pix', 'boleto'], MX: ['card', 'bank_transfer'] },
    installments: { BR: 12, MX: 24 },
    clinicOnboarding: 'hosted_kyc',
  },
  {
    id: 'asaas',
    name: 'Asaas',
    countries: ['BR'],
    purposes: ['subscriptions', 'clinic', 'payouts'],
    methods: { BR: ['pix', 'boleto', 'card'] },
    installments: { BR: 21 },
    clinicOnboarding: 'api_kyc',
  },
  {
    id: 'pagarme',
    name: 'Pagar.me',
    countries: ['BR'],
    purposes: ['clinic'],
    methods: { BR: ['pix', 'boleto', 'card'] },
    installments: { BR: 12 },
    clinicOnboarding: 'api_kyc',
  },
  {
    id: 'mercadopago',
    name: 'Mercado Pago',
    countries: MERCADO_PAGO_COUNTRIES,
    purposes: ['clinic'],
    methods: { '*': ['card'], BR: ['card', 'pix', 'boleto'], MX: ['card', 'bank_transfer'], AR: ['card', 'debit'] },
    installments: { AR: 12, BR: 12, CL: 12, CO: 36, MX: 24, PE: 12, UY: 12 },
    clinicOnboarding: 'oauth',
  },
];

const BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

export function isProviderId(id: unknown): id is ProviderId {
  return typeof id === 'string' && BY_ID.has(id as ProviderId);
}

export function providerDefinition(id: ProviderId): ProviderDefinition {
  return BY_ID.get(id) as ProviderDefinition;
}

export function providerOperatesIn(id: ProviderId, country: string): boolean {
  return providerDefinition(id).countries.includes(country);
}

/** Providers available for a purpose in a country. */
export function providersFor(country: string, purpose: ProviderPurpose): ProviderId[] {
  return PROVIDERS.filter((p) => p.purposes.includes(purpose) && p.countries.includes(country)).map((p) => p.id);
}

/** The methods a provider's table lists for a country (its own row, else the '*' row), without checking that it operates there. */
export function methodsListed(p: ProviderDefinition, country: string): readonly MethodKind[] {
  return p.methods[country] ?? p.methods['*'] ?? [];
}

export function methodsOf(id: ProviderId, country: string): readonly MethodKind[] {
  const p = providerDefinition(id);
  return p.countries.includes(country) ? methodsListed(p, country) : [];
}

export function maxInstallmentsOf(id: ProviderId, country: string): number {
  const p = providerDefinition(id);
  return p.countries.includes(country) ? (p.installments[country] ?? 1) : 1;
}
