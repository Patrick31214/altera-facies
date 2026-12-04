-- 0110 · Payments (Build 4, hand-off "payments"): the provider-agnostic payments layer.
-- Clinic receiving accounts (patients pay the clinic directly), customers at each provider,
-- charges and payment links, refunds, disputes, the verified-webhook inbox, payouts and
-- reconciliation runs. Card data never reaches us: only provider references are stored.
-- Personal data of payers (e-mail, tax ID) and provider credentials are encrypted per field.

-- Receiving accounts: a clinic's (organization) account at a provider, or a partner's account
-- for payouts. The platform's own accounts come from the environment and have no row.
create table payment_accounts (
  id uuid primary key default af_uuidv7(),
  owner_type text not null check (owner_type in ('organization', 'partner')),
  organization_id uuid references organizations (id),
  owner_user_id uuid references users (id),
  provider text not null check (provider in ('stripe', 'asaas', 'pagarme', 'mercadopago')),
  country_code char(2) not null check (country_code ~ '^[A-Z]{2}$'),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  provider_account_ref text,
  wallet_ref text,
  -- Per-account credentials (Asaas sub-account API key, Mercado Pago OAuth tokens): encrypted, never returned.
  credentials_ciphertext text,
  credentials_expires_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'onboarding', 'active', 'restricted', 'rejected', 'disconnected')),
  charges_enabled boolean not null default false,
  payouts_enabled boolean not null default false,
  requirements text[] not null default '{}',
  is_default boolean not null default false,
  last_synced_at timestamptz,
  disconnected_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint payment_accounts_owner_shape check (
    (owner_type = 'organization' and organization_id is not null) or (owner_type = 'partner' and owner_user_id is not null))
);
select af_standard_table('payment_accounts');
create unique index payment_accounts_org_provider_key on payment_accounts (organization_id, provider)
  where deleted_at is null and organization_id is not null and status <> 'disconnected';
create unique index payment_accounts_partner_provider_key on payment_accounts (owner_user_id, provider)
  where deleted_at is null and owner_user_id is not null and status <> 'disconnected';
create unique index payment_accounts_ref_key on payment_accounts (provider, provider_account_ref)
  where provider_account_ref is not null and deleted_at is null and status <> 'disconnected';
create index payment_accounts_org_idx on payment_accounts (organization_id, created_at desc) where organization_id is not null;
create index payment_accounts_owner_user_idx on payment_accounts (owner_user_id) where owner_user_id is not null;
create index payment_accounts_sync_idx on payment_accounts (status, last_synced_at) where deleted_at is null;
alter table payment_accounts enable row level security;
create policy tenant_isolation on payment_accounts
  using (af_rls_allows(organization_id) or owner_user_id = af_current_user_id())
  with check (af_rls_allows(organization_id) or owner_user_id = af_current_user_id());

-- A party (organization, patient, partner) as a customer at one provider/account.
create table payment_customers (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  provider text not null,
  account_id uuid references payment_accounts (id),
  party_type text not null check (party_type in ('organization', 'patient', 'partner', 'payer')),
  party_id uuid not null,
  provider_customer_ref text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('payment_customers');
create unique index payment_customers_key on payment_customers (provider, account_id, party_type, party_id) nulls not distinct where deleted_at is null;
create index payment_customers_org_idx on payment_customers (organization_id) where organization_id is not null;
create index payment_customers_account_idx on payment_customers (account_id) where account_id is not null;
select af_tenant_rls('payment_customers');

-- Charges: patient charges and payment links of a clinic (purpose 'patient'), and the
-- platform's charges to clinics for their subscription invoices (purpose 'subscription').
create table payment_charges (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  purpose text not null check (purpose in ('patient', 'subscription')),
  account_id uuid references payment_accounts (id),
  provider text not null check (provider in ('stripe', 'asaas', 'pagarme', 'mercadopago')),
  provider_charge_ref text,
  provider_checkout_ref text,
  amount_cents bigint not null check (amount_cents > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  refunded_cents bigint not null default 0 check (refunded_cents >= 0),
  application_fee_cents bigint not null default 0 check (application_fee_cents >= 0),
  provider_fee_cents bigint,
  methods text[] not null check (methods <@ array['card', 'pix', 'boleto', 'debit', 'bank_transfer']::text[] and cardinality(methods) > 0),
  method text,
  max_installments int not null default 1 check (max_installments between 1 and 36),
  installments int,
  status text not null default 'pending' check (status in ('pending', 'processing', 'requires_action', 'paid', 'failed', 'canceled', 'expired', 'refunded', 'partially_refunded', 'disputed')),
  description text not null check (length(description) between 1 and 500),
  payer_name text,
  payer_email_ciphertext text,
  payer_tax_id_ciphertext text,
  payer_party_type text check (payer_party_type in ('organization', 'patient', 'partner', 'payer')),
  payer_party_id uuid,
  -- What the charge is for, in another module (Build 2: 'beauty_plan', 'session'…; Build 4: 'invoice').
  source_type text check (source_type ~ '^[a-z][a-z0-9_]*$'),
  source_id uuid,
  checkout_url text,
  pix_copy_paste text,
  pix_expires_at timestamptz,
  boleto_url text,
  boleto_barcode text,
  -- Public payment-link page (/pagar/{token}): random, unguessable.
  link_token text not null check (link_token ~ '^[A-Za-z0-9_-]{20,64}$'),
  expires_at timestamptz not null,
  paid_at timestamptz,
  canceled_at timestamptz,
  failure_code text,
  last_synced_at timestamptz,
  idempotency_key text not null check (length(idempotency_key) between 1 and 200),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint payment_charges_refund_bound check (refunded_cents <= amount_cents),
  constraint payment_charges_fee_bound check (application_fee_cents < amount_cents)
);
select af_standard_table('payment_charges');
create unique index payment_charges_idempotency_key on payment_charges (organization_id, idempotency_key);
create unique index payment_charges_link_token_key on payment_charges (link_token);
create unique index payment_charges_provider_ref_key on payment_charges (provider, provider_charge_ref) where provider_charge_ref is not null;
create index payment_charges_checkout_ref_idx on payment_charges (provider, provider_checkout_ref) where provider_checkout_ref is not null;
create index payment_charges_org_idx on payment_charges (organization_id, created_at desc, id desc);
create index payment_charges_clinic_idx on payment_charges (clinic_id, created_at desc) where clinic_id is not null;
create index payment_charges_status_idx on payment_charges (organization_id, status, created_at desc);
create index payment_charges_account_idx on payment_charges (account_id) where account_id is not null;
create index payment_charges_source_idx on payment_charges (source_type, source_id) where source_id is not null;
create index payment_charges_payer_idx on payment_charges (payer_party_type, payer_party_id) where payer_party_id is not null;
create index payment_charges_open_idx on payment_charges (status, last_synced_at) where status in ('pending', 'processing', 'requires_action');
create index payment_charges_recent_idx on payment_charges (created_at desc, id desc);
select af_tenant_rls('payment_charges');

create table payment_refunds (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  charge_id uuid not null references payment_charges (id),
  amount_cents bigint not null check (amount_cents > 0),
  currency char(3) not null,
  reason text not null check (length(reason) between 3 and 500),
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed', 'canceled')),
  provider_refund_ref text,
  requested_by uuid references users (id),
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('payment_refunds');
create unique index payment_refunds_idempotency_key on payment_refunds (charge_id, idempotency_key);
create index payment_refunds_charge_idx on payment_refunds (charge_id, created_at desc);
create index payment_refunds_org_idx on payment_refunds (organization_id, created_at desc);
create index payment_refunds_requested_by_idx on payment_refunds (requested_by) where requested_by is not null;
select af_tenant_rls('payment_refunds');

create table payment_disputes (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  charge_id uuid not null references payment_charges (id),
  provider text not null,
  provider_dispute_ref text not null,
  amount_cents bigint,
  currency char(3),
  reason text,
  status text not null check (status in ('needs_response', 'under_review', 'won', 'lost', 'closed')),
  evidence_due_by timestamptz,
  evidence_note text,
  responded_by uuid references users (id),
  responded_at timestamptz,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('payment_disputes');
create unique index payment_disputes_ref_key on payment_disputes (provider, provider_dispute_ref);
create index payment_disputes_charge_idx on payment_disputes (charge_id);
create index payment_disputes_org_idx on payment_disputes (organization_id, opened_at desc);
create index payment_disputes_open_idx on payment_disputes (status, evidence_due_by) where status in ('needs_response', 'under_review');
create index payment_disputes_responded_by_idx on payment_disputes (responded_by) where responded_by is not null;
select af_tenant_rls('payment_disputes');

-- Verified webhook deliveries (the inbox). Deduplicated by the provider's event id; the payload
-- is encrypted (it carries payer data). Processing is idempotent and retried by the worker.
create table payment_events (
  id uuid primary key default af_uuidv7(),
  provider text not null,
  event_ref text not null,
  event_type text not null,
  account_ref text,
  payload_ciphertext text not null,
  status text not null default 'received' check (status in ('received', 'processed', 'ignored', 'failed')),
  attempts int not null default 0,
  last_error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('payment_events');
create unique index payment_events_ref_key on payment_events (provider, event_ref);
create index payment_events_pending_idx on payment_events (status, received_at) where status in ('received', 'failed');
create index payment_events_recent_idx on payment_events (received_at desc, id desc);

-- Payouts: money the platform sends (partners, affiliates, agents) and money providers sent to
-- a clinic (recorded from notifications, for the clinic's view).
create table payment_payouts (
  id uuid primary key default af_uuidv7(),
  direction text not null check (direction in ('outgoing', 'incoming')),
  beneficiary_type text not null check (beneficiary_type in ('partner', 'organization')),
  beneficiary_user_id uuid references users (id),
  organization_id uuid references organizations (id),
  account_id uuid references payment_accounts (id),
  provider text not null,
  provider_payout_ref text,
  amount_cents bigint not null check (amount_cents > 0),
  currency char(3) not null,
  method text not null check (method in ('pix', 'connected_account', 'provider')),
  -- Pix key of the beneficiary (encrypted) when paid by Pix.
  destination_ciphertext text,
  destination_hint text,
  status text not null default 'pending_approval' check (status in ('pending_approval', 'approved', 'processing', 'paid', 'failed', 'canceled')),
  description text not null,
  requested_by uuid references users (id),
  approved_by uuid references users (id),
  approved_at timestamptz,
  paid_at timestamptz,
  failure_reason text,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint payment_payouts_beneficiary check (
    (beneficiary_type = 'partner' and beneficiary_user_id is not null) or (beneficiary_type = 'organization' and organization_id is not null))
);
select af_standard_table('payment_payouts');
create unique index payment_payouts_idempotency_key on payment_payouts (idempotency_key);
create unique index payment_payouts_provider_ref_key on payment_payouts (provider, provider_payout_ref) where provider_payout_ref is not null;
create index payment_payouts_status_idx on payment_payouts (status, created_at desc, id desc);
create index payment_payouts_beneficiary_idx on payment_payouts (beneficiary_user_id, created_at desc) where beneficiary_user_id is not null;
create index payment_payouts_org_idx on payment_payouts (organization_id, created_at desc) where organization_id is not null;
create index payment_payouts_account_idx on payment_payouts (account_id) where account_id is not null;
create index payment_payouts_requested_by_idx on payment_payouts (requested_by) where requested_by is not null;
create index payment_payouts_approved_by_idx on payment_payouts (approved_by) where approved_by is not null;
alter table payment_payouts enable row level security;
create policy tenant_isolation on payment_payouts
  using (af_rls_allows(organization_id) or beneficiary_user_id = af_current_user_id())
  with check (af_rls_allows(organization_id));

-- Reconciliation runs: open charges compared with the provider's truth.
create table payment_reconciliation_runs (
  id uuid primary key default af_uuidv7(),
  provider text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  checked int not null default 0,
  corrected int not null default 0,
  failed int not null default 0,
  corrections jsonb not null default '[]'::jsonb,
  status text not null default 'running' check (status in ('running', 'completed', 'failed')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('payment_reconciliation_runs');
create index payment_reconciliation_runs_recent_idx on payment_reconciliation_runs (started_at desc);

grant select, insert, update on payment_accounts, payment_customers, payment_charges, payment_refunds, payment_disputes,
  payment_events, payment_payouts, payment_reconciliation_runs to af_app;
