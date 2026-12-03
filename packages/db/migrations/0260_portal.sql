-- 0260 · Build 2 The patient portal: patient accounts and sign-in (one-time codes by WhatsApp or
-- e-mail, passkeys), sessions, clinic invitations, Web Push for patients and the photos a clinic
-- shares with its patient.
--
-- A portal account is a PERSON, identified by the contacts they verified (phone, e-mail). It links
-- to one patient record per organization (a person can be a patient of several clinics); each
-- link is created by a clinic invitation and can be revoked by the clinic. Identity tables are
-- global (like users and sessions) and protected by the action layer; the links and the shared
-- photos belong to an organization and are isolated by tenant RLS.

create table portal_accounts (
  id uuid primary key default af_uuidv7(),
  status text not null default 'active' check (status in ('active', 'disabled')),
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  time_zone text not null default 'America/Sao_Paulo',
  -- consecutive wrong codes across challenges (lockout) and the lock itself
  failed_code_count int not null default 0 check (failed_code_count >= 0),
  locked_until timestamptz,
  last_sign_in_at timestamptz,
  -- push preferences per category ({"portal.message": false, …}; absent = category default) and quiet hours
  push_categories jsonb not null default '{}'::jsonb check (jsonb_typeof(push_categories) = 'object'),
  quiet_hours_enabled boolean not null default false,
  quiet_start time not null default '22:00',
  quiet_end time not null default '07:00',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('portal_accounts');

-- Verified contacts. A verified contact belongs to exactly one account (the sign-in identifier).
create table portal_contacts (
  id uuid primary key default af_uuidv7(),
  account_id uuid not null references portal_accounts (id),
  kind text not null check (kind in ('phone', 'email')),
  value_ciphertext text not null,
  value_bidx bytea not null,
  hint text not null,
  verified_at timestamptz not null,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('portal_contacts');
create unique index portal_contacts_value_key on portal_contacts (kind, value_bidx) where deleted_at is null;
create index portal_contacts_account_idx on portal_contacts (account_id) where deleted_at is null;

-- Account ↔ patient record of one organization. Created by the clinic's invitation (status
-- 'invited', with a one-time link token — a secret, cleared once used or replaced), activated
-- when the patient proves the invited contact with a one-time code, revoked by the clinic.
create table portal_links (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  account_id uuid references portal_accounts (id),
  status text not null default 'invited' check (status in ('invited', 'active', 'revoked')),
  -- the patient contact the invitation went to (and the one-time codes for accepting it)
  contact_id uuid not null references patient_contacts (id),
  contact_kind text not null check (contact_kind in ('phone', 'email')),
  invite_token_hash bytea,
  invite_expires_at timestamptz,
  invited_by uuid not null references users (id),
  invited_at timestamptz not null,
  invite_channel text check (invite_channel in ('whatsapp', 'email')),
  accepted_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references users (id),
  revoke_reason text check (length(revoke_reason) <= 500),
  -- the last time the patient read the clinic's messages in the portal (unread counts)
  messages_read_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint portal_links_active_account check (status <> 'active' or account_id is not null),
  constraint portal_links_token check ((invite_token_hash is null) or (status = 'invited' and invite_expires_at is not null)),
  constraint portal_links_revoked check ((status = 'revoked') = (revoked_at is not null))
);
select af_standard_table('portal_links');
select af_tenant_rls('portal_links');
-- One open link (invited or active) per patient record.
create unique index portal_links_patient_open on portal_links (patient_id) where status in ('invited', 'active') and deleted_at is null;
create unique index portal_links_token_key on portal_links (invite_token_hash) where invite_token_hash is not null;
create index portal_links_account_idx on portal_links (account_id, status) where account_id is not null and deleted_at is null;
create index portal_links_org_idx on portal_links (organization_id, status, created_at desc);
create index portal_links_clinic_idx on portal_links (clinic_id, status);
create index portal_links_contact_idx on portal_links (contact_id);
create index portal_links_invited_by_idx on portal_links (invited_by);
create index portal_links_revoked_by_idx on portal_links (revoked_by) where revoked_by is not null;

-- One-time codes. Secrets: only an HMAC of the code is stored, and the row is hard-deleted as
-- soon as it is used, burned by too many attempts or expired (law 3: secrets are truly deleted).
create table portal_codes (
  id uuid primary key default af_uuidv7(),
  purpose text not null check (purpose in ('sign_in', 'invite')),
  -- null when the contact has no account: the challenge exists so the answer looks the same
  account_id uuid references portal_accounts (id),
  link_id uuid references portal_links (id),
  channel text not null check (channel in ('whatsapp', 'email')),
  contact_bidx bytea not null,
  code_hash bytea not null,
  attempts int not null default 0 check (attempts >= 0),
  expires_at timestamptz not null,
  ip inet,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint portal_codes_invite check ((purpose = 'invite') = (link_id is not null))
);
select af_standard_table('portal_codes', allow_hard_delete => true);
create index portal_codes_expiry_idx on portal_codes (expires_at);
create index portal_codes_account_idx on portal_codes (account_id) where account_id is not null;
create index portal_codes_link_idx on portal_codes (link_id) where link_id is not null;

-- Append-only log of sign-in attempts: the per-contact and per-IP rate limits and the lockout
-- read it (no clear contact or IP is stored: blind index and HMAC only).
create table portal_sign_in_events (
  id uuid primary key default af_uuidv7(),
  occurred_at timestamptz not null default now(),
  kind text not null check (kind in ('code_requested', 'code_failed', 'code_verified', 'passkey_failed', 'locked', 'rate_limited')),
  contact_bidx bytea,
  ip_hash bytea,
  account_id uuid references portal_accounts (id)
);
create trigger af_append_only before update or delete on portal_sign_in_events for each row execute function af_forbid_mutation();
create index portal_sign_in_events_contact_idx on portal_sign_in_events (contact_bidx, kind, occurred_at desc) where contact_bidx is not null;
create index portal_sign_in_events_ip_idx on portal_sign_in_events (ip_hash, kind, occurred_at desc) where ip_hash is not null;
create index portal_sign_in_events_account_idx on portal_sign_in_events (account_id, kind, occurred_at desc) where account_id is not null;
create index portal_sign_in_events_time_brin on portal_sign_in_events using brin (occurred_at);

-- Patient sessions (httpOnly cookie). The token rotates; the previous token stays valid for a
-- short grace period (requests already in flight). Only SHA-256 hashes are stored.
create table portal_sessions (
  id uuid primary key default af_uuidv7(),
  account_id uuid not null references portal_accounts (id),
  token_hash bytea not null,
  token_issued_at timestamptz not null,
  previous_token_hash bytea,
  previous_valid_until timestamptz,
  method text not null check (method in ('code_whatsapp', 'code_email', 'passkey')),
  device_uuid uuid,
  user_agent text check (length(user_agent) <= 500),
  ip inet,
  last_seen_at timestamptz not null default now(),
  idle_expires_at timestamptz not null,
  absolute_expires_at timestamptz not null,
  revoked_at timestamptz,
  revoke_reason text check (revoke_reason in ('sign_out', 'sign_out_everywhere', 'removed_device', 'access_revoked', 'account_disabled')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('portal_sessions');
create unique index portal_sessions_token_key on portal_sessions (token_hash);
create index portal_sessions_previous_idx on portal_sessions (previous_token_hash) where previous_token_hash is not null;
create index portal_sessions_account_idx on portal_sessions (account_id, last_seen_at desc) where revoked_at is null;
create index portal_sessions_expiry_idx on portal_sessions (absolute_expires_at) where revoked_at is null;

-- Passkeys of patients (phishing-resistant sign-in, user-verified, discoverable).
create table portal_passkeys (
  id uuid primary key default af_uuidv7(),
  account_id uuid not null references portal_accounts (id),
  credential_id text not null,
  public_key bytea not null,
  sign_count bigint not null default 0 check (sign_count >= 0),
  transports text[] not null default '{}',
  name text not null check (length(name) between 1 and 60),
  aaguid text,
  backed_up boolean not null default false,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('portal_passkeys');
create unique index portal_passkeys_credential_key on portal_passkeys (credential_id) where deleted_at is null;
create index portal_passkeys_account_idx on portal_passkeys (account_id) where deleted_at is null;

-- Web Push subscriptions of patients (one per device; endpoint and keys encrypted).
create table portal_push_subscriptions (
  id uuid primary key default af_uuidv7(),
  account_id uuid not null references portal_accounts (id),
  device_uuid uuid,
  endpoint_ciphertext text not null,
  endpoint_hash bytea not null,
  p256dh_ciphertext text not null,
  auth_ciphertext text not null,
  label text not null check (length(label) between 1 and 120),
  user_agent text check (length(user_agent) <= 500),
  status text not null default 'active' check (status in ('active', 'expired', 'removed')),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_count int not null default 0 check (failure_count >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('portal_push_subscriptions');
create unique index portal_push_endpoint_key on portal_push_subscriptions (endpoint_hash) where deleted_at is null;
create index portal_push_account_idx on portal_push_subscriptions (account_id) where status = 'active' and deleted_at is null;

-- The patient's notifications (each deep-links to the exact place in the portal). Texts are
-- neutral (no clinical content); the details are shown in the portal after sign-in.
create table portal_notifications (
  id uuid primary key default af_uuidv7(),
  account_id uuid not null references portal_accounts (id),
  -- the patient record it is about (its organization is the patient's; the table is account-scoped)
  patient_id uuid references patients (id),
  category text not null check (category ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  title text not null check (length(title) between 1 and 200),
  body text check (length(body) <= 500),
  link text not null check (link ~ '^/[^/]'),
  source_type text,
  source_id text,
  read_at timestamptz,
  push_status text not null default 'pending' check (push_status in ('pending', 'sent', 'skipped', 'deferred', 'failed')),
  push_deferred_until timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('portal_notifications');
create index portal_notifications_account_idx on portal_notifications (account_id, created_at desc, id desc) where deleted_at is null;
create index portal_notifications_unread_idx on portal_notifications (account_id) where read_at is null and deleted_at is null;
create unique index portal_notifications_source on portal_notifications (account_id, category, source_type, source_id) where source_id is not null and deleted_at is null;
create index portal_notifications_patient_idx on portal_notifications (patient_id) where patient_id is not null;

-- Standardized photos the clinic chose to show the patient in the portal ("Minha evolução").
-- Unsharing is a soft delete (restorable, audited).
create table portal_photo_shares (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  patient_id uuid not null references patients (id),
  photo_id uuid not null references patient_photos (id),
  shared_by uuid not null references users (id),
  shared_at timestamptz not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('portal_photo_shares');
select af_tenant_rls('portal_photo_shares');
create unique index portal_photo_shares_photo on portal_photo_shares (photo_id) where deleted_at is null;
create index portal_photo_shares_patient_idx on portal_photo_shares (patient_id, shared_at desc) where deleted_at is null;
create index portal_photo_shares_org_idx on portal_photo_shares (organization_id);
create index portal_photo_shares_shared_by_idx on portal_photo_shares (shared_by);

-- Runtime privileges: the defaults (select, insert, update) cover every table above; the sign-in
-- log is insert-only for the runtime role, and one-time codes (secrets) may be deleted.
revoke update on portal_sign_in_events from af_app;
grant delete on portal_codes to af_app;
