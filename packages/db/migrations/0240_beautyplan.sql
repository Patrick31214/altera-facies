-- 0240 · Build 2 Beauty Plan: sending, the patient's view, acceptance (an e-signed document),
-- payment (Build 4 charges) and progress (treatment sessions). Builds on the plan drafts of 0201.
--
-- A plan's content changes only as a draft; every save is a new version number. Sending freezes
-- the current version (beauty_plan_versions, sealed snapshot + SHA-256) and issues the acceptance
-- document; changing a sent plan makes it a draft again (a new version) and invalidates the old
-- acceptance link. Payments are Build 4 charges with source_type 'beauty_plan' and source_id = the
-- plan (the finance ledger prorates them over the plan's items). Nothing is ever hard-deleted.

-- ── The plan: lifecycle, payment state, payment options ─────────────────────────────────
alter table beauty_plans drop constraint beauty_plans_status_check;
alter table beauty_plans add constraint beauty_plans_status_check
  check (status in ('draft', 'sent', 'viewed', 'accepted', 'in_progress', 'completed', 'declined', 'expired', 'cancelled'));
alter table beauty_plans
  add column payment_status text not null default 'none'
    check (payment_status in ('none', 'pending', 'partially_paid', 'paid', 'partially_refunded', 'refunded')),
  -- the options the clinic offers (each within the country's and the receiving account's limits)
  add column payment_methods text[] not null default '{pix,boleto,card}'
    check (payment_methods <@ array['pix', 'boleto', 'card']::text[] and cardinality(payment_methods) between 1 and 3),
  add column max_installments int not null default 1 check (max_installments between 1 and 36),
  add column cash_discount_bps int not null default 0 check (cash_discount_bps between 0 and 5000),
  add column allow_per_step boolean not null default false,
  -- what the patient chose (set when the first charge of the version is created)
  add column payment_option text check (payment_option in ('cash', 'card', 'per_step')),
  -- everything the patient owes under the chosen option (all versions), and what came in
  add column target_cents bigint check (target_cents >= 0),
  add column paid_cents bigint not null default 0 check (paid_cents >= 0),
  add column refunded_cents bigint not null default 0 check (refunded_cents >= 0),
  add column accepted_at timestamptz,
  add column accepted_version int,
  add column started_at timestamptz,
  add column completed_at timestamptz,
  -- the Face AI analysis whose photo illustrates the plan's areas (always "simulação ilustrativa")
  add column face_analysis_id uuid,
  add column sent_channel text check (sent_channel in ('whatsapp', 'email', 'portal'));
create index beauty_plans_due_idx on beauty_plans (valid_until) where status in ('sent', 'viewed') and deleted_at is null;
create index beauty_plans_org_status_idx on beauty_plans (organization_id, status, updated_at desc, id desc) where deleted_at is null;
create index beauty_plans_face_analysis_idx on beauty_plans (face_analysis_id) where face_analysis_id is not null;

-- ── Sent versions (frozen) ─────────────────────────────────────────────────────────────────
create table beauty_plan_versions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  plan_id uuid not null references beauty_plans (id),
  number int not null check (number >= 1),
  -- the whole plan as the patient received it (sealed with the field key)
  content_ciphertext text not null,
  content_sha256 char(64) not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  investment_cents bigint not null check (investment_cents >= 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  -- the acceptance document (signed by the patient with a one-time code)
  document_id uuid not null references documents (id),
  sent_at timestamptz not null,
  sent_by uuid references users (id),
  accepted_at timestamptz,
  superseded_at timestamptz,
  superseded_reason text check (length(superseded_reason) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('beauty_plan_versions');
select af_tenant_rls('beauty_plan_versions');
create unique index beauty_plan_versions_number on beauty_plan_versions (plan_id, number);
create unique index beauty_plan_versions_document on beauty_plan_versions (document_id);
create index beauty_plan_versions_org_idx on beauty_plan_versions (organization_id);
create index beauty_plan_versions_sent_by_idx on beauty_plan_versions (sent_by) where sent_by is not null;

-- A frozen version never changes (only its acceptance and supersession are recorded).
create or replace function af_protect_beauty_plan_version() returns trigger
language plpgsql as $$
begin
  if new.content_ciphertext is distinct from old.content_ciphertext or new.content_sha256 is distinct from old.content_sha256
    or new.number is distinct from old.number or new.plan_id is distinct from old.plan_id
    or new.investment_cents is distinct from old.investment_cents or new.document_id is distinct from old.document_id then
    raise exception 'a sent Beauty Plan version never changes' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger af_protect_version before update on beauty_plan_versions for each row execute function af_protect_beauty_plan_version();

-- ── The status timeline (append-only) ──────────────────────────────────────────────────────
create table beauty_plan_events (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  plan_id uuid not null references beauty_plans (id),
  version int not null,
  kind text not null check (kind in (
    'created', 'sent', 'resent', 'viewed', 'revised', 'accepted', 'expired', 'cancelled', 'archived', 'restored',
    'charge_created', 'charge_canceled', 'payment_paid', 'payment_failed', 'payment_refunded', 'payment_expired',
    'step_linked', 'step_unlinked', 'started', 'completed')),
  actor_type text not null check (actor_type in ('user', 'patient', 'system')),
  actor_user_id uuid references users (id),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
  at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('beauty_plan_events');
select af_tenant_rls('beauty_plan_events');
create index beauty_plan_events_plan_idx on beauty_plan_events (plan_id, at desc, id desc);
create index beauty_plan_events_org_idx on beauty_plan_events (organization_id);
create index beauty_plan_events_actor_idx on beauty_plan_events (actor_user_id) where actor_user_id is not null;

-- ── Progress: plan steps done in treatment sessions ────────────────────────────────────────
create table beauty_plan_item_sessions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  plan_id uuid not null references beauty_plans (id),
  item_id uuid not null references beauty_plan_items (id),
  session_id uuid not null references treatment_sessions (id),
  linked_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('beauty_plan_item_sessions');
select af_tenant_rls('beauty_plan_item_sessions');
create unique index beauty_plan_item_sessions_unique on beauty_plan_item_sessions (item_id, session_id) where deleted_at is null;
create index beauty_plan_item_sessions_plan_idx on beauty_plan_item_sessions (plan_id) where deleted_at is null;
create index beauty_plan_item_sessions_session_idx on beauty_plan_item_sessions (session_id);
create index beauty_plan_item_sessions_org_idx on beauty_plan_item_sessions (organization_id);
create index beauty_plan_item_sessions_linked_by_idx on beauty_plan_item_sessions (linked_by) where linked_by is not null;

-- ── The clinic's plan presentation and default payment options ─────────────────────────────
create table beauty_plan_settings (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- null: the organization's defaults; a unit may override them
  clinic_id uuid references clinics (id),
  logo_object_id uuid references stored_objects (id),
  accent_color text check (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  default_validity_days int not null default 30 check (default_validity_days between 1 and 180),
  payment_methods text[] not null default '{pix,boleto,card}'
    check (payment_methods <@ array['pix', 'boleto', 'card']::text[] and cardinality(payment_methods) between 1 and 3),
  max_installments int not null default 10 check (max_installments between 1 and 36),
  cash_discount_bps int not null default 0 check (cash_discount_bps between 0 and 5000),
  allow_per_step boolean not null default false,
  closing_note text check (length(closing_note) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('beauty_plan_settings');
select af_tenant_rls('beauty_plan_settings');
create unique index beauty_plan_settings_scope on beauty_plan_settings (organization_id, coalesce(clinic_id, '00000000-0000-0000-0000-000000000000'::uuid)) where deleted_at is null;
create index beauty_plan_settings_clinic_idx on beauty_plan_settings (clinic_id) where clinic_id is not null;
create index beauty_plan_settings_logo_idx on beauty_plan_settings (logo_object_id) where logo_object_id is not null;

-- ── Patients' receipts of paid charges (PDF/A, generated once, kept) ───────────────────────
create table payment_receipts (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  charge_id uuid not null references payment_charges (id),
  object_id uuid not null references stored_objects (id),
  sha256 char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('payment_receipts');
select af_tenant_rls('payment_receipts');
create unique index payment_receipts_charge on payment_receipts (charge_id) where deleted_at is null;
create index payment_receipts_org_idx on payment_receipts (organization_id);
create index payment_receipts_object_idx on payment_receipts (object_id);

-- The patient's own charges, newest first (portal "Pagamentos").
create index payment_charges_patient_idx on payment_charges (payer_party_id, created_at desc, id desc) where payer_party_type = 'patient' and deleted_at is null;

-- A signing link opened from the patient portal (the patient asked for it there).
alter table document_signing_requests drop constraint document_signing_requests_channel_check;
alter table document_signing_requests add constraint document_signing_requests_channel_check check (channel in ('whatsapp', 'email', 'portal'));

grant select, insert, update on beauty_plan_versions, beauty_plan_events, beauty_plan_item_sessions, beauty_plan_settings, payment_receipts to af_app;
