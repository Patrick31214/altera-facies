-- 0295 · Build 2 LGPD self-service (health data is sensitive personal data, LGPD art. 11 and 18):
-- the organization's data-protection officer ("encarregado") shown to patients, the data subject's
-- requests (export/portability, correction, deletion/anonymisation) with their legal deadline and
-- escalation, and the exports themselves. An export file is a copy of the patient's data, encrypted
-- with its own data key; the file is purged when it expires (a secret-like artifact) while every
-- request and export record is kept. Patient-written text is field-encrypted. Nothing is hard-deleted.

create table lgpd_settings (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  dpo_name text check (length(dpo_name) between 2 and 160),
  dpo_email text check (length(dpo_email) between 3 and 254),
  dpo_phone text check (length(dpo_phone) between 3 and 40),
  -- how the patient reaches the officer, office hours, the privacy notice
  dpo_notes text check (length(dpo_notes) <= 1000),
  privacy_policy_url text check (privacy_policy_url ~ '^https://' and length(privacy_policy_url) <= 500),
  -- the answer deadline the organization commits to (LGPD: up to 15 days for a full answer)
  response_days int not null default 15 check (response_days between 1 and 15),
  -- how long an export stays downloadable before its file is purged
  export_ttl_days int not null default 7 check (export_ttl_days between 1 and 30),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('lgpd_settings');
select af_tenant_rls('lgpd_settings');
create unique index lgpd_settings_org on lgpd_settings (organization_id) where deleted_at is null;

create table lgpd_requests (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  patient_id uuid not null references patients (id),
  kind text not null check (kind in ('export', 'correction', 'deletion')),
  status text not null default 'open' check (status in ('open', 'in_review', 'completed', 'rejected', 'cancelled')),
  source text not null check (source in ('portal', 'staff')),
  requested_by_account uuid references portal_accounts (id),
  requested_by_user uuid references users (id),
  -- why staff started the request on the patient's behalf
  staff_reason text check (length(staff_reason) <= 500),
  -- what a correction is about
  section text check (section in ('identity', 'contact', 'address', 'anamnesis', 'clinical_record', 'other')),
  -- the patient's words (sealed: may contain health data)
  details_ciphertext text,
  attachment_object_id uuid references stored_objects (id),
  due_at timestamptz not null,
  assigned_to uuid references users (id),
  assigned_at timestamptz,
  decided_at timestamptz,
  decided_by uuid references users (id),
  -- the answer shown to the patient (sealed) and, for deletions, the legal basis of the decision
  decision_ciphertext text,
  legal_basis text check (legal_basis in ('legal_retention', 'regular_exercise_of_rights', 'health_protection', 'consent_withdrawn', 'not_applicable', 'other')),
  -- what was changed when a correction was accepted: field names in clear, before/after sealed
  applied_fields text[] not null default '{}',
  applied_ciphertext text,
  -- 0 = not escalated, 1 = due soon, 2 = overdue, 3+ = overdue reminders
  escalation_level smallint not null default 0 check (escalation_level >= 0),
  last_escalated_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint lgpd_requests_requester check (
    (source = 'portal' and requested_by_account is not null)
    or (source = 'staff' and requested_by_user is not null and staff_reason is not null)
  ),
  constraint lgpd_requests_section check ((kind = 'correction') = (section is not null)),
  constraint lgpd_requests_decided check ((status in ('completed', 'rejected')) = (decided_at is not null) or kind = 'export')
);
select af_standard_table('lgpd_requests');
select af_tenant_rls('lgpd_requests');
create index lgpd_requests_queue_idx on lgpd_requests (organization_id, status, due_at, id) where deleted_at is null;
create index lgpd_requests_open_due_idx on lgpd_requests (due_at) where status in ('open', 'in_review') and deleted_at is null;
create index lgpd_requests_patient_idx on lgpd_requests (patient_id, created_at desc, id desc) where deleted_at is null;
create index lgpd_requests_clinic_idx on lgpd_requests (clinic_id) where clinic_id is not null;
create index lgpd_requests_assigned_idx on lgpd_requests (assigned_to, status) where assigned_to is not null;
create index lgpd_requests_account_idx on lgpd_requests (requested_by_account) where requested_by_account is not null;
create index lgpd_requests_user_idx on lgpd_requests (requested_by_user) where requested_by_user is not null;
create index lgpd_requests_decided_by_idx on lgpd_requests (decided_by) where decided_by is not null;
create index lgpd_requests_attachment_idx on lgpd_requests (attachment_object_id) where attachment_object_id is not null;

create table lgpd_exports (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  request_id uuid not null references lgpd_requests (id),
  patient_id uuid not null references patients (id),
  status text not null default 'queued' check (status in ('queued', 'building', 'ready', 'failed', 'expired')),
  -- the encrypted ZIP in object storage (the file is purged at expiry; this row stays)
  object_key text,
  dek_ciphertext text,
  iv bytea,
  auth_tag bytea,
  byte_size bigint check (byte_size >= 0),
  sha256 char(64) check (sha256 ~ '^[0-9a-f]{64}$'),
  file_count int check (file_count >= 0),
  -- how many items of each kind went in (no content)
  contents jsonb not null default '{}'::jsonb check (jsonb_typeof(contents) = 'object'),
  attempts int not null default 0 check (attempts >= 0),
  failure text check (length(failure) <= 500),
  ready_at timestamptz,
  expires_at timestamptz,
  purged_at timestamptz,
  downloads int not null default 0 check (downloads >= 0),
  last_downloaded_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint lgpd_exports_ready check (status <> 'ready' or (object_key is not null and dek_ciphertext is not null and ready_at is not null and expires_at is not null))
);
select af_standard_table('lgpd_exports');
select af_tenant_rls('lgpd_exports');
create unique index lgpd_exports_request on lgpd_exports (request_id);
create index lgpd_exports_patient_idx on lgpd_exports (patient_id, created_at desc);
create index lgpd_exports_org_idx on lgpd_exports (organization_id);
create index lgpd_exports_expiry_idx on lgpd_exports (expires_at) where status = 'ready';
