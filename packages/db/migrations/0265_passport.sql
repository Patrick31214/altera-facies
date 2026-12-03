-- 0265 · Build 2 Beauty Passport: the patient's shareable aesthetic history (computed on read from
-- sessions, records, lots and alerts; nothing clinical is copied here) and its share links. A link
-- is created by the patient in the portal or by permitted staff on the patient's behalf (with the
-- recorded reason); its token is unguessable (256 bits) and only its SHA-256 is stored; it always
-- expires; an optional access code is stored as an HMAC; it can be revoked at any time; every
-- opening is recorded (time, IP hash, device) and shown to the patient. Nothing is hard-deleted.

-- Per-organization rules for share links (absent row = the defaults below).
create table passport_settings (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- patients may create links in the portal
  patient_links_enabled boolean not null default true,
  -- the longest validity a link may get, and the validity offered by default (hours)
  max_link_hours int not null default 720 check (max_link_hours between 1 and 2160),
  default_link_hours int not null default 168 check (default_link_hours between 1 and 2160),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint passport_settings_default_le_max check (default_link_hours <= max_link_hours)
);
select af_standard_table('passport_settings');
select af_tenant_rls('passport_settings');
create unique index passport_settings_org on passport_settings (organization_id) where deleted_at is null;

create table passport_links (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  patient_id uuid not null references patients (id),
  -- SHA-256 of the 256-bit token (the clear token exists once, in the creation response)
  token_hash bytea not null check (length(token_hash) = 32),
  -- which parts of the Passport the recipient sees
  sections text[] not null check (cardinality(sections) between 1 and 4 and sections <@ array['procedures', 'products', 'alerts', 'photos']::text[]),
  expires_at timestamptz not null,
  recipient_label text check (length(recipient_label) between 1 and 120),
  -- HMAC of the optional access code; wrong codes lock the code entry for a while
  access_code_hash bytea,
  code_failures int not null default 0 check (code_failures >= 0),
  code_locked_until timestamptz,
  created_via text not null check (created_via in ('portal', 'staff')),
  created_by_user uuid references users (id),
  created_by_account uuid references portal_accounts (id),
  creation_reason text check (length(creation_reason) <= 500),
  revoked_at timestamptz,
  revoked_via text check (revoked_via in ('portal', 'staff', 'consent')),
  revoked_by_user uuid references users (id),
  revoked_by_account uuid references portal_accounts (id),
  revocation_reason text check (length(revocation_reason) <= 500),
  view_count int not null default 0 check (view_count >= 0),
  first_viewed_at timestamptz,
  last_viewed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint passport_links_creator check (
    (created_via = 'staff' and created_by_user is not null and creation_reason is not null)
    or (created_via = 'portal' and created_by_account is not null)
  ),
  constraint passport_links_revoked check ((revoked_at is null) = (revoked_via is null))
);
select af_standard_table('passport_links');
select af_tenant_rls('passport_links');
create unique index passport_links_token on passport_links (token_hash);
create index passport_links_patient_idx on passport_links (patient_id, created_at desc, id desc) where deleted_at is null;
create index passport_links_org_idx on passport_links (organization_id);
create index passport_links_clinic_idx on passport_links (clinic_id) where clinic_id is not null;
create index passport_links_created_by_user_idx on passport_links (created_by_user) where created_by_user is not null;
create index passport_links_created_by_account_idx on passport_links (created_by_account) where created_by_account is not null;
create index passport_links_revoked_by_user_idx on passport_links (revoked_by_user) where revoked_by_user is not null;
create index passport_links_revoked_by_account_idx on passport_links (revoked_by_account) where revoked_by_account is not null;

-- The token, the patient and the creator of a link never change (a new link is made instead).
create or replace function af_protect_passport_link() returns trigger
language plpgsql as $$
begin
  if new.token_hash is distinct from old.token_hash or new.patient_id is distinct from old.patient_id
    or new.organization_id is distinct from old.organization_id or new.sections is distinct from old.sections
    or new.created_via is distinct from old.created_via or new.created_by_user is distinct from old.created_by_user
    or new.created_by_account is distinct from old.created_by_account
    or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then
    raise exception 'a passport link never changes its token, patient, sections or revocation' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger af_protect_passport_link before update on passport_links for each row execute function af_protect_passport_link();

-- Every opening of a link (the patient sees this list).
create table passport_views (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  link_id uuid not null references passport_links (id),
  patient_id uuid not null references patients (id),
  viewed_at timestamptz not null,
  -- HMAC of the viewer's IP address (never the clear address) and a readable device label
  ip_hash bytea,
  user_agent text check (length(user_agent) <= 300),
  device text check (length(device) <= 80),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('passport_views');
select af_tenant_rls('passport_views');
create index passport_views_link_idx on passport_views (link_id, viewed_at desc) where deleted_at is null;
create index passport_views_patient_idx on passport_views (patient_id, viewed_at desc);
create index passport_views_org_idx on passport_views (organization_id);

-- A recorded view never changes (only its soft-delete metadata may be set).
create or replace function af_protect_passport_view() returns trigger
language plpgsql as $$
begin
  if new.link_id is distinct from old.link_id or new.viewed_at is distinct from old.viewed_at
    or new.ip_hash is distinct from old.ip_hash or new.user_agent is distinct from old.user_agent then
    raise exception 'a recorded passport view never changes' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger af_protect_passport_view before update on passport_views for each row execute function af_protect_passport_view();
