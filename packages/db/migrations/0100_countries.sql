-- 0100 · Countries (Build 4, hand-off "countries"): every organization and clinic has an ISO 3166-1
-- country with generic tax-ID and address fields; the Founder switches each country on for sale
-- with its own languages, currency, payment providers and prices. Brazil is the default.
--
-- The foundation's Brazil-only columns are migrated without losing data:
--   organizations.cnpj_*  → tax_id_* (type 'br.cnpj')
--   clinics.cnpj_*        → tax_id_* (type 'br.cnpj')
--   clinics.address_line  → address_line1
--   clinics.state         → region (subdivision key, e.g. 'SP')
--   clinics.cep           → postal_code (Brazilian format 'NNNNN-NNN')
-- Encrypted values keep their ciphertext: the additional authenticated data of the tax-ID columns
-- stays bound to the label 'cnpj' (see TAX_ID_AAD_COLUMN in packages/core), so nothing is re-encrypted.

-- ── Organizations ─────────────────────────────────────────────────────────────────
alter table organizations rename column cnpj_ciphertext to tax_id_ciphertext;
alter table organizations rename column cnpj_bidx to tax_id_bidx;
alter index organizations_cnpj_bidx_idx rename to organizations_tax_id_bidx_idx;
alter table organizations
  add column country_code char(2) not null default 'BR' check (country_code ~ '^[A-Z]{2}$'),
  add column tax_id_type text check (tax_id_type ~ '^[a-z]{2}\.[a-z0-9_]+$'),
  add column address_line1 text check (length(address_line1) <= 200),
  add column address_line2 text check (length(address_line2) <= 200),
  add column district text check (length(district) <= 120),
  add column city text check (length(city) <= 120),
  add column region text check (length(region) <= 120),
  add column postal_code text check (length(postal_code) <= 20),
  add column sorting_code text check (length(sorting_code) <= 20),
  add constraint organizations_tax_id_shape check ((tax_id_ciphertext is null) = (tax_id_type is null));
update organizations set tax_id_type = 'br.cnpj' where tax_id_ciphertext is not null;
create index organizations_country_idx on organizations (country_code, created_at desc, id desc) where deleted_at is null;

-- ── Clinics (units) ───────────────────────────────────────────────────────────────
alter table clinics rename column cnpj_ciphertext to tax_id_ciphertext;
alter table clinics rename column cnpj_bidx to tax_id_bidx;
alter index clinics_cnpj_bidx_idx rename to clinics_tax_id_bidx_idx;
alter table clinics rename column address_line to address_line1;
alter table clinics rename column state to region;
alter table clinics alter column region type text;
alter table clinics drop constraint clinics_cep_check;
alter table clinics rename column cep to postal_code;
alter table clinics alter column postal_code type text;
update clinics set postal_code = substr(postal_code, 1, 5) || '-' || substr(postal_code, 6, 3)
  where postal_code ~ '^[0-9]{8}$';
alter table clinics
  add column country_code char(2) not null default 'BR' check (country_code ~ '^[A-Z]{2}$'),
  add column tax_id_type text check (tax_id_type ~ '^[a-z]{2}\.[a-z0-9_]+$'),
  add column address_line2 text check (length(address_line2) <= 200),
  add column district text check (length(district) <= 120),
  add column sorting_code text check (length(sorting_code) <= 20),
  add constraint clinics_tax_id_shape check ((tax_id_ciphertext is null) = (tax_id_type is null)),
  add constraint clinics_address_lengths check (
    length(address_line1) <= 200 and length(city) <= 120 and length(region) <= 120 and length(postal_code) <= 20);
update clinics set tax_id_type = 'br.cnpj' where tax_id_ciphertext is not null;
-- Clinics follow their organization's country unless set otherwise.
update clinics c set country_code = o.country_code from organizations o where o.id = c.organization_id;
create index clinics_country_idx on clinics (country_code) where deleted_at is null;

-- ── The Founder's per-country switches ────────────────────────────────────────────
-- A country without a row runs on the catalog defaults (off for sale, except Brazil).
create table country_settings (
  id uuid primary key default af_uuidv7(),
  country_code char(2) not null check (country_code ~ '^[A-Z]{2}$'),
  sale_enabled boolean not null default false,
  launched_at timestamptz,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  -- BCP 47 content languages offered in the country, and the interface locale by default.
  languages text[] not null check (cardinality(languages) between 1 and 20),
  default_locale text not null check (default_locale in ('pt-BR', 'en', 'es')),
  default_time_zone text not null,
  -- Payment providers by purpose, in order of preference (see packages/core/src/payments).
  subscription_providers text[] not null default '{}',
  clinic_providers text[] not null default '{}',
  payout_providers text[] not null default '{}',
  payment_methods text[] not null default '{card}' check (payment_methods <@ array['card', 'pix', 'boleto', 'debit', 'bank_transfer']::text[]),
  max_installments int not null default 1 check (max_installments between 1 and 24),
  prices_include_tax boolean not null default true,
  note text check (length(note) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('country_settings');
create unique index country_settings_country_key on country_settings (country_code) where deleted_at is null;
create index country_settings_sale_idx on country_settings (sale_enabled) where deleted_at is null;

-- Plan prices per country (the plan's own price is the Brazilian one, the default country).
create table plan_country_prices (
  id uuid primary key default af_uuidv7(),
  plan_id uuid not null references plans (id),
  country_code char(2) not null check (country_code ~ '^[A-Z]{2}$'),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  price_monthly_cents bigint not null check (price_monthly_cents >= 0),
  price_annual_cents bigint not null check (price_annual_cents >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('plan_country_prices');
create unique index plan_country_prices_key on plan_country_prices (plan_id, country_code) where deleted_at is null;
create index plan_country_prices_country_idx on plan_country_prices (country_code) where deleted_at is null;

-- Usage prices (WhatsApp, AI, 3D) per country; country_code null is the default price.
alter table usage_prices add column country_code char(2) check (country_code ~ '^[A-Z]{2}$');
drop index usage_prices_one_current;
create unique index usage_prices_one_current on usage_prices (meter_key, country_code)
  nulls not distinct where effective_until is null and deleted_at is null;
create index usage_prices_country_idx on usage_prices (country_code, meter_key) where country_code is not null;

grant select, insert, update on country_settings, plan_country_prices to af_app;
