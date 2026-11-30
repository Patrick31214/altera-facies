-- 0120 · Subscription charging (Build 4): clinics subscribe and pay with the provider chosen for their
-- country; invoices and receipts; dunning with retries and a grace period; suspension and reactivation
-- rules the Founder configures. Entitlements follow payment events (a suspended or incomplete
-- subscription grants nothing: resolveEntitlements only reads trialing, active and past_due).

-- Subscriptions: new states and the provider link.
--   incomplete: checkout started, the first payment method/payment is not confirmed yet
--   suspended:  unpaid past the grace period (no entitlements until paid)
alter table subscriptions drop constraint subscriptions_status_check;
alter table subscriptions add constraint subscriptions_status_check
  check (status in ('incomplete', 'trialing', 'active', 'past_due', 'suspended', 'paused', 'canceled'));
alter table subscriptions
  add column country_code char(2) check (country_code ~ '^[A-Z]{2}$'),
  add column provider_customer_ref text,
  add column provider_checkout_ref text,
  add column checkout_url text,
  add column cancel_at_period_end boolean not null default false,
  add column grace_until timestamptz,
  add column suspended_at timestamptz,
  add column past_due_since timestamptz,
  add column referral_code text check (length(referral_code) <= 80),
  add column paid_invoices int not null default 0 check (paid_invoices >= 0);
update subscriptions s set country_code = o.country_code from organizations o where o.id = s.organization_id;
create unique index subscriptions_provider_ref_key on subscriptions (provider, provider_ref) where provider_ref is not null;
create index subscriptions_checkout_ref_idx on subscriptions (provider, provider_checkout_ref) where provider_checkout_ref is not null;
create index subscriptions_dunning_idx on subscriptions (status, grace_until) where status in ('past_due', 'suspended', 'incomplete');
create index subscriptions_period_end_idx on subscriptions (current_period_end) where cancel_at_period_end;
create index subscriptions_country_idx on subscriptions (country_code, status) where deleted_at is null;

-- Sequential invoice numbers per year (gap-free under concurrency: one row per year, locked on use).
create table invoice_number_sequences (
  year int primary key,
  last_number int not null default 0
);

create table invoices (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  subscription_id uuid not null references subscriptions (id),
  plan_id uuid not null references plans (id),
  number text not null,
  status text not null default 'open' check (status in ('open', 'paid', 'void', 'uncollectible', 'refunded', 'partially_refunded')),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  amount_paid_cents bigint not null default 0 check (amount_paid_cents >= 0),
  amount_refunded_cents bigint not null default 0 check (amount_refunded_cents >= 0),
  -- [{ "description": "...", "quantity": 1, "unitAmountCents": 49900, "amountCents": 49900 }]
  lines jsonb not null default '[]'::jsonb,
  period_start timestamptz not null,
  period_end timestamptz not null,
  due_at timestamptz not null,
  paid_at timestamptz,
  voided_at timestamptz,
  void_reason text,
  provider text not null check (provider in ('stripe', 'asaas', 'pagarme', 'mercadopago', 'manual')),
  provider_invoice_ref text,
  hosted_url text,
  attempt_count int not null default 0,
  next_attempt_at timestamptz,
  last_failure_reason text,
  -- Snapshot of the customer as billed (fiscal document): name and address in clear, tax ID encrypted.
  customer_name text not null,
  customer_tax_id_type text,
  customer_tax_id_ciphertext text,
  customer_address_lines text[] not null default '{}',
  customer_country char(2) not null,
  receipt_number text,
  sequence int not null default 1 check (sequence >= 1),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint invoices_period check (period_end > period_start),
  constraint invoices_totals check (total_cents = subtotal_cents - discount_cents),
  constraint invoices_refund_bound check (amount_refunded_cents <= amount_paid_cents)
);
select af_standard_table('invoices');
create unique index invoices_number_key on invoices (number);
create unique index invoices_provider_ref_key on invoices (provider, provider_invoice_ref) where provider_invoice_ref is not null;
create index invoices_org_idx on invoices (organization_id, created_at desc, id desc);
create index invoices_subscription_idx on invoices (subscription_id, period_start desc);
create index invoices_plan_idx on invoices (plan_id);
create index invoices_status_idx on invoices (status, due_at) where status = 'open';
create index invoices_next_attempt_idx on invoices (next_attempt_at) where status = 'open' and next_attempt_at is not null;
create index invoices_recent_idx on invoices (created_at desc, id desc);
create index invoices_paid_idx on invoices (paid_at desc) where paid_at is not null;
select af_tenant_rls('invoices');

-- The Founder's dunning rules, per country (country_code null = the default for every country).
create table dunning_policies (
  id uuid primary key default af_uuidv7(),
  country_code char(2) check (country_code ~ '^[A-Z]{2}$'),
  -- Days after the due date when a failed/unpaid invoice is retried (cards) or reminded (Pix, boleto).
  retry_days int[] not null default '{1,3,5,7}' check (cardinality(retry_days) between 0 and 10),
  -- Days before the due date when the clinic is reminded (Pix/boleto invoices).
  reminder_days_before int[] not null default '{3,0}' check (cardinality(reminder_days_before) between 0 and 5),
  -- Past due but still entitled for this many days, then suspended.
  grace_days int not null default 7 check (grace_days between 0 and 60),
  -- Suspended for this many days, then canceled.
  cancel_after_days int not null default 45 check (cancel_after_days between 1 and 365),
  -- Paying the overdue invoice reactivates the subscription at once.
  reactivate_on_payment boolean not null default true,
  -- Abandoned checkouts are closed after this many hours.
  incomplete_expiry_hours int not null default 24 check (incomplete_expiry_hours between 1 and 720),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('dunning_policies');
create unique index dunning_policies_country_key on dunning_policies (country_code) nulls not distinct where deleted_at is null;

-- What dunning did for each invoice (retries, reminders, suspension, reactivation).
create table dunning_actions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  subscription_id uuid not null references subscriptions (id),
  invoice_id uuid references invoices (id),
  kind text not null check (kind in ('reminder', 'retry', 'suspend', 'reactivate', 'cancel', 'trial_ending', 'checkout_expired')),
  result text not null check (result in ('done', 'paid', 'failed', 'skipped')),
  note text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('dunning_actions');
create unique index dunning_actions_once on dunning_actions (invoice_id, kind, (date_trunc('day', occurred_at at time zone 'UTC')))
  where invoice_id is not null;
create index dunning_actions_org_idx on dunning_actions (organization_id, occurred_at desc);
create index dunning_actions_subscription_idx on dunning_actions (subscription_id, occurred_at desc);
create index dunning_actions_invoice_idx on dunning_actions (invoice_id) where invoice_id is not null;
select af_tenant_rls('dunning_actions');

grant select, insert, update on invoices, dunning_policies, dunning_actions, invoice_number_sequences to af_app;

-- The sequence table is never deleted from (law 3).
create trigger af_no_delete before delete on invoice_number_sequences for each row execute function af_forbid_delete();
