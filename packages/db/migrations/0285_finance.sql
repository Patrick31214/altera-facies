-- 0285 · Build 2 Finance AI and Smart Pricing.
--
-- The finance views (revenue, cost per procedure, margins, cash flow, receivables) are computed
-- from the sources of truth — patient charges and refunds (0110), completed treatment sessions,
-- record applications and the stock lots they consumed (0201), agenda rooms (0210) — and never
-- copied. This migration adds only what has no other source: the organization's finance settings,
-- hourly time costs per unit, the market band and target margin per procedure, manual expenses
-- and the Smart Pricing suggestions a person confirms or dismisses. Every row soft-deletes.
-- Money is integer minor units plus an ISO 4217 currency, always side by side.

-- One row per organization (created on first save; defaults apply until then).
create table finance_settings (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- target margin over the full cost of a session, in basis points (40% = 4000)
  target_margin_bp int not null default 4000 check (target_margin_bp between 0 and 9500),
  -- how many days of sessions and bookings the pricing engine reads
  pricing_lookback_days int not null default 90 check (pricing_lookback_days between 14 and 730),
  -- suggested prices are rounded to this many minor units (null = one whole unit of the currency)
  price_rounding_minor bigint check (price_rounding_minor between 1 and 100000000),
  -- how card payments in installments reach the clinic: all at once (anticipated by the provider)
  -- or one part every 30 days
  card_settlement text not null default 'upfront' check (card_settlement in ('upfront', 'per_installment')),
  -- insight thresholds
  margin_drop_alert_bp int not null default 1000 check (margin_drop_alert_bp between 100 and 10000),
  overdue_alert_days int not null default 7 check (overdue_alert_days between 1 and 365),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('finance_settings');
select af_tenant_rls('finance_settings');
create unique index finance_settings_org on finance_settings (organization_id) where deleted_at is null;

-- Hourly cost of a professional's or a room's time in a unit, effective from a date. A row without
-- subject is the unit's default for that kind. The rate of a session is the latest row effective on
-- the session's local date, so history keeps the rates of its time.
create table finance_cost_rates (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  kind text not null check (kind in ('professional', 'room')),
  -- users.id (professional) or agenda_rooms.id (room); null = unit default
  subject_id uuid,
  hourly_cost_cents bigint not null check (hourly_cost_cents between 0 and 100000000),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  effective_from date not null,
  notes text check (length(notes) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('finance_cost_rates');
select af_tenant_rls('finance_cost_rates');
create unique index finance_cost_rates_key on finance_cost_rates (clinic_id, kind, subject_id, effective_from) nulls not distinct where deleted_at is null;
create index finance_cost_rates_lookup_idx on finance_cost_rates (clinic_id, kind, subject_id, effective_from desc) where deleted_at is null;
create index finance_cost_rates_org_idx on finance_cost_rates (organization_id);

-- Per procedure: the local market band the clinic observed and an optional target margin.
create table finance_procedure_pricing (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  procedure_id uuid not null references procedures (id),
  target_margin_bp int check (target_margin_bp between 0 and 9500),
  market_min_cents bigint check (market_min_cents >= 0),
  market_max_cents bigint check (market_max_cents >= 0),
  currency char(3) check (currency ~ '^[A-Z]{3}$'),
  notes text check (length(notes) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint finance_procedure_pricing_band check (
    (market_min_cents is null and market_max_cents is null and currency is null)
    or (market_min_cents is not null and market_max_cents is not null and currency is not null and market_min_cents <= market_max_cents))
);
select af_standard_table('finance_procedure_pricing');
select af_tenant_rls('finance_procedure_pricing');
create unique index finance_procedure_pricing_key on finance_procedure_pricing (procedure_id) where deleted_at is null;
create index finance_procedure_pricing_org_idx on finance_procedure_pricing (organization_id);

-- Manual expenses (rent, salaries, marketing, taxes…). Paid when paid_on is set.
create table finance_expenses (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- null = the organization's (shared by every unit)
  clinic_id uuid references clinics (id),
  category text not null check (category in ('rent', 'payroll', 'professional_fees', 'supplies', 'equipment', 'marketing', 'software', 'utilities', 'taxes', 'financial', 'maintenance', 'other')),
  description text not null check (length(description) between 2 and 300),
  supplier text check (length(supplier) <= 160),
  document_ref text check (length(document_ref) <= 80),
  amount_cents bigint not null check (amount_cents > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  due_on date not null,
  paid_on date,
  notes text check (length(notes) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('finance_expenses');
select af_tenant_rls('finance_expenses');
create index finance_expenses_org_due_idx on finance_expenses (organization_id, due_on desc, id desc) where deleted_at is null;
create index finance_expenses_clinic_due_idx on finance_expenses (clinic_id, due_on desc, id desc) where deleted_at is null and clinic_id is not null;
create index finance_expenses_paid_idx on finance_expenses (organization_id, paid_on) where paid_on is not null and deleted_at is null;
create index finance_expenses_open_idx on finance_expenses (organization_id, due_on) where paid_on is null and deleted_at is null;
create index finance_expenses_archived_idx on finance_expenses (organization_id, deleted_at desc) where deleted_at is not null;

-- Smart Pricing: a suggested price for a procedure, computed by the deterministic engine (inputs kept
-- as they were), optionally explained by the AI. A person with permission confirms it (the procedure's
-- price changes, audited) or dismisses it. At most one open suggestion per procedure.
create table finance_price_suggestions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  procedure_id uuid not null references procedures (id),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  current_price_cents bigint check (current_price_cents >= 0),
  suggested_price_cents bigint not null check (suggested_price_cents >= 0),
  cost_per_session_cents bigint not null check (cost_per_session_cents >= 0),
  target_margin_bp int not null check (target_margin_bp between 0 and 9500),
  -- {sessions, productCents, timeCents, feeCents, estimated, costPlusCents, demand: {recent, previous, adjustBp}, band, roundingMinor, lookbackDays}
  inputs jsonb not null,
  reasons text[] not null default '{}',
  status text not null default 'open' check (status in ('open', 'confirmed', 'dismissed', 'superseded')),
  ai_explanation text,
  ai_refined_price_cents bigint check (ai_refined_price_cents >= 0),
  ai_model text,
  ai_cost_cents bigint check (ai_cost_cents >= 0),
  ai_cost_currency char(3),
  ai_explained_at timestamptz,
  ai_explained_by uuid references users (id),
  confirmed_price_cents bigint check (confirmed_price_cents >= 0),
  decided_by uuid references users (id),
  decided_at timestamptz,
  decision_note text check (length(decision_note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint finance_price_suggestions_decided check ((status in ('confirmed', 'dismissed')) = (decided_at is not null)),
  constraint finance_price_suggestions_confirmed check ((status = 'confirmed') = (confirmed_price_cents is not null))
);
select af_standard_table('finance_price_suggestions');
select af_tenant_rls('finance_price_suggestions');
create unique index finance_price_suggestions_open on finance_price_suggestions (procedure_id) where status = 'open' and deleted_at is null;
create index finance_price_suggestions_org_idx on finance_price_suggestions (organization_id, created_at desc, id desc) where deleted_at is null;
create index finance_price_suggestions_procedure_idx on finance_price_suggestions (procedure_id, created_at desc);
create index finance_price_suggestions_decided_by_idx on finance_price_suggestions (decided_by) where decided_by is not null;
create index finance_price_suggestions_explained_by_idx on finance_price_suggestions (ai_explained_by) where ai_explained_by is not null;

-- A receivable the clinic resolved outside the payments layer: paid outside it (cash, a transfer
-- received directly — counted as revenue on settled_on), written off as uncollectible, or not owed
-- (re-issued as another charge, agreed otherwise). Only open,
-- unpaid charges can be resolved; archiving the row (soft delete) reopens the receivable.
create table finance_receivable_resolutions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  charge_id uuid not null references payment_charges (id),
  kind text not null check (kind in ('paid_outside', 'uncollectible', 'not_owed')),
  method text check (method in ('cash', 'pix', 'bank_transfer', 'card_machine', 'other')),
  settled_on date not null,
  amount_cents bigint not null check (amount_cents > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  reason text not null check (length(reason) between 3 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint finance_receivable_resolutions_method check ((kind = 'paid_outside') = (method is not null))
);
select af_standard_table('finance_receivable_resolutions');
select af_tenant_rls('finance_receivable_resolutions');
create unique index finance_receivable_resolutions_charge on finance_receivable_resolutions (charge_id) where deleted_at is null;
create index finance_receivable_resolutions_settled_idx on finance_receivable_resolutions (organization_id, settled_on) where deleted_at is null;

-- Indexes the finance views read through on the source tables (paid charges by date, completed
-- sessions by date, open charges by due date, succeeded refunds by date).
create index finance_charges_paid_idx on payment_charges (organization_id, paid_at) where paid_at is not null and purpose = 'patient' and deleted_at is null;
create index finance_charges_open_due_idx on payment_charges (organization_id, expires_at)
  where purpose = 'patient' and deleted_at is null and status in ('pending', 'processing', 'requires_action', 'failed', 'expired');
create index finance_refunds_succeeded_idx on payment_refunds (organization_id, created_at) where status = 'succeeded' and deleted_at is null;
create index finance_sessions_completed_idx on treatment_sessions (organization_id, completed_at) where status = 'completed' and deleted_at is null;
create index finance_sessions_procedure_starts_idx on treatment_sessions (procedure_id, starts_at) where deleted_at is null and procedure_id is not null;
create index finance_records_session_live_idx on clinical_records (session_id) where session_id is not null and deleted_at is null;
