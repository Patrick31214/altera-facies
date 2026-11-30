-- 0002 · Identity: users, credentials, MFA, devices, sessions, one-time tokens, the Founder.
-- These tables are global (a person can belong to several organizations), so they are
-- protected by the permission engine rather than by tenant RLS.

create table users (
  id uuid primary key default af_uuidv7(),
  email_ciphertext text not null,
  email_bidx bytea not null,
  display_name text not null check (length(display_name) between 1 and 200),
  phone_ciphertext text,
  phone_bidx bytea,
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  time_zone text not null default 'America/Sao_Paulo',
  status text not null default 'active' check (status in ('active', 'disabled')),
  failed_sign_in_count int not null default 0 check (failed_sign_in_count >= 0),
  locked_until timestamptz,
  last_sign_in_at timestamptz,
  mfa_enrolled_at timestamptz,
  password_changed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('users');
create unique index users_email_bidx_key on users (email_bidx) where deleted_at is null;
create index users_phone_bidx_idx on users (phone_bidx) where phone_bidx is not null;
create index users_created_at_id_idx on users (created_at desc, id desc);
create index users_status_idx on users (status) where deleted_at is null;

-- Password credentials. Replacing a password overwrites the hash: replaced hashes are
-- security secrets and are truly deleted (law 3 exception).
create table credentials (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  kind text not null default 'password' check (kind in ('password')),
  secret_hash text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('credentials', allow_hard_delete => true);
create unique index credentials_user_kind_key on credentials (user_id, kind) where deleted_at is null;

-- TOTP factors (secret encrypted). Removed or replaced factors are hard-deleted (secret).
create table mfa_totp_factors (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  secret_ciphertext text not null,
  label text not null default 'Autenticador',
  confirmed_at timestamptz,
  last_used_step bigint,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('mfa_totp_factors', allow_hard_delete => true);
create index mfa_totp_factors_user_idx on mfa_totp_factors (user_id);
create unique index mfa_totp_factors_one_confirmed on mfa_totp_factors (user_id) where confirmed_at is not null and deleted_at is null;

-- Passkeys / WebAuthn credentials. Public keys are not secrets: removal is a soft delete.
create table webauthn_credentials (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  credential_id text not null,
  public_key bytea not null,
  sign_count bigint not null default 0,
  transports text[] not null default '{}',
  aaguid text,
  device_type text check (device_type in ('singleDevice', 'multiDevice')),
  backed_up boolean not null default false,
  name text not null default 'Passkey',
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('webauthn_credentials');
create unique index webauthn_credentials_credential_id_key on webauthn_credentials (credential_id);
create index webauthn_credentials_user_idx on webauthn_credentials (user_id) where deleted_at is null;

-- Recovery codes (HMAC-hashed). Regenerating them hard-deletes the previous set (secrets).
create table recovery_codes (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  code_hash bytea not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('recovery_codes', allow_hard_delete => true);
create index recovery_codes_user_idx on recovery_codes (user_id);
create unique index recovery_codes_hash_key on recovery_codes (user_id, code_hash);

-- Devices: browsers (identified by a long-lived device cookie) and mobile installations
-- (X-Device-Id, a UUID kept in the Keychain).
create table devices (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  device_uuid uuid not null,
  platform text not null check (platform in ('web', 'ios', 'android')),
  name text,
  user_agent text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_ip inet,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('devices');
create unique index devices_user_device_key on devices (user_id, device_uuid) where deleted_at is null;
create index devices_user_last_seen_idx on devices (user_id, last_seen_at desc);

create table sessions (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  device_id uuid references devices (id),
  kind text not null check (kind in ('web', 'mobile')),
  state text not null check (state in ('pending_mfa', 'pending_mfa_setup', 'active', 'revoked', 'expired')),
  -- SHA-256 of the session cookie value (web) or of the current access token (mobile).
  token_hash bytea,
  access_expires_at timestamptz,
  mfa_method text check (mfa_method in ('totp', 'webauthn', 'recovery_code')),
  mfa_verified_at timestamptz,
  mfa_failed_attempts int not null default 0,
  step_up_at timestamptz,
  ip inet,
  user_agent text,
  last_seen_at timestamptz not null default now(),
  idle_expires_at timestamptz not null,
  absolute_expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid,
  revoke_reason text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('sessions');
create unique index sessions_token_hash_key on sessions (token_hash) where token_hash is not null;
create index sessions_user_state_idx on sessions (user_id, state, last_seen_at desc);
create index sessions_device_idx on sessions (device_id);
create index sessions_expiry_idx on sessions (absolute_expires_at) where state in ('active', 'pending_mfa', 'pending_mfa_setup');

-- Mobile refresh tokens: rotate on every use and are bound to the session's device.
-- Reuse of a consumed token revokes the whole session (token family). Secrets: hard-deletable.
create table refresh_tokens (
  id uuid primary key default af_uuidv7(),
  session_id uuid not null references sessions (id),
  token_hash bytea not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('refresh_tokens', allow_hard_delete => true);
create unique index refresh_tokens_hash_key on refresh_tokens (token_hash);
create index refresh_tokens_session_idx on refresh_tokens (session_id);
create index refresh_tokens_expiry_idx on refresh_tokens (expires_at);

-- One-time tokens (password reset). Secrets: hard-deletable once used or expired.
create table auth_tokens (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  purpose text not null check (purpose in ('password_reset')),
  token_hash bytea not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  requested_ip inet,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('auth_tokens', allow_hard_delete => true);
create unique index auth_tokens_hash_key on auth_tokens (token_hash);
create index auth_tokens_user_idx on auth_tokens (user_id, purpose);
create index auth_tokens_expiry_idx on auth_tokens (expires_at);

-- The Founder: a unique, permanent singleton. Not a role. The row can never be changed
-- or removed, and the Founder's user can never be disabled, locked or deleted (law 5).
create table founder (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references users (id),
  bootstrapped_at timestamptz not null default now(),
  bootstrapped_from text
);

create or replace function af_founder_user_id() returns uuid
language sql stable parallel safe as $$
  select user_id from founder where singleton
$$;

create or replace function af_founder_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'founder_protected: the Founder record is permanent' using errcode = 'AF001';
end
$$;
create trigger af_founder_immutable before update or delete on founder
  for each row execute function af_founder_immutable();

create or replace function af_protect_founder_user() returns trigger
language plpgsql as $$
begin
  if old.id = af_founder_user_id() then
    if new.status <> 'active' or new.deleted_at is not null or new.locked_until is not null then
      raise exception 'founder_protected: the Founder cannot be disabled, locked or removed' using errcode = 'AF001';
    end if;
  end if;
  return new;
end
$$;
create trigger af_protect_founder_user before update on users
  for each row execute function af_protect_founder_user();

-- Nobody but the Founder can remove the Founder's second factors or end the Founder's sessions.
create or replace function af_protect_founder_factor() returns trigger
language plpgsql as $$
declare
  founder_id uuid := af_founder_user_id();
  actor uuid := af_current_user_id();
begin
  if founder_id is not null and old.user_id = founder_id and actor is distinct from founder_id then
    if tg_op = 'DELETE' or (new.deleted_at is not null and old.deleted_at is null) then
      raise exception 'founder_protected: only the Founder manages the Founder''s factors' using errcode = 'AF001';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;
create trigger af_protect_founder_factor before update or delete on mfa_totp_factors
  for each row execute function af_protect_founder_factor();
create trigger af_protect_founder_factor before update or delete on webauthn_credentials
  for each row execute function af_protect_founder_factor();
create trigger af_protect_founder_factor before update or delete on recovery_codes
  for each row execute function af_protect_founder_factor();
create trigger af_protect_founder_factor before update or delete on credentials
  for each row execute function af_protect_founder_factor();

create or replace function af_protect_founder_session() returns trigger
language plpgsql as $$
declare
  founder_id uuid := af_founder_user_id();
  actor uuid := af_current_user_id();
begin
  if founder_id is not null and old.user_id = founder_id and new.state = 'revoked' and old.state <> 'revoked'
     and actor is distinct from founder_id then
    raise exception 'founder_protected: only the Founder can end the Founder''s sessions' using errcode = 'AF001';
  end if;
  return new;
end
$$;
create trigger af_protect_founder_session before update on sessions
  for each row execute function af_protect_founder_session();
