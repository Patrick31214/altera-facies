import { bigint, boolean, char, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

/** Country, tax ID and postal address columns shared by organizations and clinics (migration 0100). */
export const countryColumns = () => ({
  countryCode: char('country_code', { length: 2 }).notNull().default('BR'),
  taxIdType: text('tax_id_type'),
  taxIdCiphertext: text('tax_id_ciphertext'),
  taxIdBidx: bytea('tax_id_bidx'),
  addressLine1: text('address_line1'),
  addressLine2: text('address_line2'),
  district: text('district'),
  city: text('city'),
  region: text('region'),
  postalCode: text('postal_code'),
  sortingCode: text('sorting_code'),
});

export type PaymentMethodKind = 'card' | 'pix' | 'boleto' | 'debit' | 'bank_transfer';

/** The Founder's per-country switches. A country without a row runs on the catalog defaults. */
export const countrySettings = pgTable('country_settings', {
  ...standardColumns(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  saleEnabled: boolean('sale_enabled').notNull().default(false),
  launchedAt: tstz('launched_at'),
  currency: char('currency', { length: 3 }).notNull(),
  languages: text('languages').array().notNull(),
  defaultLocale: text('default_locale').$type<'pt-BR' | 'en' | 'es'>().notNull(),
  defaultTimeZone: text('default_time_zone').notNull(),
  subscriptionProviders: text('subscription_providers').array().notNull().default([]),
  clinicProviders: text('clinic_providers').array().notNull().default([]),
  payoutProviders: text('payout_providers').array().notNull().default([]),
  paymentMethods: text('payment_methods').array().$type<PaymentMethodKind[]>().notNull().default(['card']),
  maxInstallments: integer('max_installments').notNull().default(1),
  pricesIncludeTax: boolean('prices_include_tax').notNull().default(true),
  note: text('note'),
});

/** Plan prices per country (the plan's own price is the default country's). */
export const planCountryPrices = pgTable('plan_country_prices', {
  ...standardColumns(),
  planId: uuid('plan_id').notNull(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  priceMonthlyCents: bigint('price_monthly_cents', { mode: 'number' }).notNull(),
  priceAnnualCents: bigint('price_annual_cents', { mode: 'number' }).notNull(),
});
