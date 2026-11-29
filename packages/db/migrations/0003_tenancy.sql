-- 0003 · Tenancy and permissions: organizations (clinic groups), clinics (units),
-- memberships, the permission catalog, role templates, grants and invitations.

create table organizations (
  id uuid primary key default af_uuidv7(),
  name text not null check (length(name) between 1 and 200),
  legal_name text,
  cnpj_ciphertext text,
  cnpj_bidx bytea,
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  status text not null default 'active' check (status in ('active', 'suspended')),
  time_zone text not null default 'America/Sao_Paulo',
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('organizations');
create unique index organizations_slug_key on organizations (slug) where deleted_at is null;
create index organizations_cnpj_bidx_idx on organizations (cnpj_bidx) where cnpj_bidx is not null;
create index organizations_created_at_id_idx on organizations (created_at desc, id desc);
create index organizations_status_idx on organizations (status) where deleted_at is null;

create table clinics (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  name text not null check (length(name) between 1 and 200),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  cnpj_ciphertext text,
  cnpj_bidx bytea,
  phone_ciphertext text,
  phone_bidx bytea,
  time_zone text not null default 'America/Sao_Paulo',
  address_line text,
  city text,
  state char(2),
  cep char(8) check (cep ~ '^[0-9]{8}$'),
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('clinics');
create index clinics_organization_idx on clinics (organization_id, created_at desc, id desc);
create unique index clinics_org_slug_key on clinics (organization_id, slug) where deleted_at is null;
create index clinics_cnpj_bidx_idx on clinics (cnpj_bidx) where cnpj_bidx is not null;
create index clinics_phone_bidx_idx on clinics (phone_bidx) where phone_bidx is not null;

create table memberships (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  user_id uuid not null references users (id),
  status text not null default 'active' check (status in ('active', 'suspended')),
  title text,
  invited_by uuid,
  joined_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('memberships');
create unique index memberships_org_user_key on memberships (organization_id, user_id) where deleted_at is null;
create index memberships_user_idx on memberships (user_id) where deleted_at is null;
create index memberships_org_created_idx on memberships (organization_id, created_at desc, id desc);

-- Units a member works at (a professional can work in several clinics).
create table membership_clinics (
  id uuid primary key default af_uuidv7(),
  membership_id uuid not null references memberships (id),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('membership_clinics');
create unique index membership_clinics_key on membership_clinics (membership_id, clinic_id) where deleted_at is null;
create index membership_clinics_clinic_idx on membership_clinics (clinic_id);
create index membership_clinics_org_idx on membership_clinics (organization_id);

-- Permission catalog, synchronised from code (packages/core) on every deploy.
-- Retired keys are soft-deleted, never removed.
create table permissions (
  id uuid primary key default af_uuidv7(),
  key text not null unique check (key ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  module text not null,
  resource text not null,
  action text not null,
  allowed_scopes text[] not null check (allowed_scopes <@ array['platform', 'organization', 'clinic', 'own']::text[] and cardinality(allowed_scopes) > 0),
  sensitive boolean not null default false,
  self_service boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('permissions');
create index permissions_module_idx on permissions (module, key);

-- Roles are editable templates. A role pre-fills a member's grants; grants are the source
-- of truth. organization_id null = platform-team template.
create table roles (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  name text not null check (length(name) between 1 and 100),
  description text,
  system_key text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('roles');
create unique index roles_org_name_key on roles (organization_id, lower(name)) nulls not distinct where deleted_at is null;
create index roles_org_idx on roles (organization_id, created_at desc, id desc);

create table role_permissions (
  id uuid primary key default af_uuidv7(),
  role_id uuid not null references roles (id),
  organization_id uuid references organizations (id),
  permission_key text not null references permissions (key),
  scope_type text not null check (scope_type in ('platform', 'organization', 'clinic', 'own')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('role_permissions');
create unique index role_permissions_key on role_permissions (role_id, permission_key) where deleted_at is null;
create index role_permissions_permission_idx on role_permissions (permission_key);
create index role_permissions_org_idx on role_permissions (organization_id);

-- Grants: user x permission x scope. Default deny: no grant, no access.
create table grants (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  permission_key text not null references permissions (key),
  scope_type text not null check (scope_type in ('platform', 'organization', 'clinic', 'own')),
  organization_id uuid references organizations (id),
  clinic_id uuid references clinics (id),
  granted_by uuid references users (id),
  source_role_id uuid references roles (id),
  expires_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint grants_scope_shape check (
    (scope_type = 'platform' and organization_id is null and clinic_id is null)
    or (scope_type = 'organization' and organization_id is not null and clinic_id is null)
    or (scope_type = 'clinic' and organization_id is not null and clinic_id is not null)
    or (scope_type = 'own' and organization_id is not null)
  )
);
select af_standard_table('grants');
create unique index grants_unique_active on grants (user_id, permission_key, scope_type, organization_id, clinic_id)
  nulls not distinct where deleted_at is null;
create index grants_user_idx on grants (user_id) where deleted_at is null;
create index grants_org_idx on grants (organization_id, user_id) where deleted_at is null;
create index grants_clinic_idx on grants (clinic_id) where clinic_id is not null;
create index grants_permission_idx on grants (permission_key);
create index grants_granted_by_idx on grants (granted_by);
create index grants_source_role_idx on grants (source_role_id) where source_role_id is not null;

create table invitations (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  email_ciphertext text not null,
  email_bidx bytea not null,
  display_name text,
  title text,
  message text,
  token_hash bytea not null,
  expires_at timestamptz not null,
  role_id uuid references roles (id),
  -- [{ "permissionKey": "...", "scopeType": "organization|clinic|own|platform", "clinicId": "..." }]
  grant_spec jsonb not null default '[]'::jsonb,
  clinic_ids uuid[] not null default '{}',
  invited_by uuid not null references users (id),
  accepted_at timestamptz,
  accepted_user_id uuid references users (id),
  revoked_at timestamptz,
  revoked_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('invitations');
create unique index invitations_token_hash_key on invitations (token_hash);
create index invitations_org_idx on invitations (organization_id, created_at desc, id desc);
create index invitations_email_bidx_idx on invitations (email_bidx);
create index invitations_role_idx on invitations (role_id) where role_id is not null;
create index invitations_invited_by_idx on invitations (invited_by);
create index invitations_accepted_user_idx on invitations (accepted_user_id) where accepted_user_id is not null;

-- ── Row-level security ────────────────────────────────────────────────────────────
alter table organizations enable row level security;
create policy tenant_isolation on organizations
  using (af_rls_allows(id)
         or exists (select 1 from memberships m
                    where m.organization_id = organizations.id and m.user_id = af_current_user_id()
                      and m.deleted_at is null and m.status = 'active'))
  with check (af_rls_allows(id));

alter table clinics enable row level security;
create policy tenant_isolation on clinics
  using (af_rls_allows(organization_id)
         or exists (select 1 from memberships m
                    where m.organization_id = clinics.organization_id and m.user_id = af_current_user_id()
                      and m.deleted_at is null and m.status = 'active'))
  with check (af_rls_allows(organization_id));

alter table memberships enable row level security;
create policy tenant_isolation on memberships
  using (af_rls_allows(organization_id) or user_id = af_current_user_id())
  with check (af_rls_allows(organization_id));

select af_tenant_rls('membership_clinics');
create policy own_rows on membership_clinics for select
  using (exists (select 1 from memberships m where m.id = membership_clinics.membership_id
                 and m.user_id = af_current_user_id()));

alter table roles enable row level security;
create policy read_templates on roles for select using (organization_id is null or af_rls_allows(organization_id));
create policy tenant_isolation on roles using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));

alter table role_permissions enable row level security;
create policy read_templates on role_permissions for select using (organization_id is null or af_rls_allows(organization_id));
create policy tenant_isolation on role_permissions using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));

-- A user always sees their own grants (the permission engine loads them before the
-- tenant context exists); writes require the tenant (or platform) context.
alter table grants enable row level security;
create policy tenant_isolation on grants
  using (af_rls_allows(organization_id) or user_id = af_current_user_id())
  with check (af_rls_allows(organization_id));

select af_tenant_rls('invitations');

-- ── Instant permission-cache invalidation ─────────────────────────────────────────
-- Any change to grants, memberships, role templates or user status notifies every API
-- and worker process (LISTEN af_perm_invalidate) so cached permission sets are dropped.
create or replace function af_notify_perm_change() returns trigger
language plpgsql as $$
declare
  payload text;
begin
  if tg_table_name in ('grants', 'memberships') then
    payload := coalesce(new.user_id, old.user_id)::text;
  elsif tg_table_name = 'users' then
    payload := coalesce(new.id, old.id)::text;
  elsif tg_table_name = 'membership_clinics' then
    payload := (select user_id::text from memberships where id = coalesce(new.membership_id, old.membership_id));
  else
    payload := '*';
  end if;
  perform pg_notify('af_perm_invalidate', coalesce(payload, '*'));
  return null;
end
$$;
create trigger af_perm_notify after insert or update or delete on grants
  for each row execute function af_notify_perm_change();
create trigger af_perm_notify after insert or update or delete on memberships
  for each row execute function af_notify_perm_change();
create trigger af_perm_notify after insert or update or delete on membership_clinics
  for each row execute function af_notify_perm_change();
create trigger af_perm_notify after update of status, deleted_at on users
  for each row execute function af_notify_perm_change();
create trigger af_perm_notify after update of status, deleted_at on organizations
  for each row execute function af_notify_perm_change();
create trigger af_perm_notify after update of status, deleted_at on clinics
  for each row execute function af_notify_perm_change();
create trigger af_perm_notify after insert or update on permissions
  for each statement execute function af_notify_perm_change();
create trigger af_perm_notify after insert on founder
  for each statement execute function af_notify_perm_change();

-- The Founder's memberships can only be changed by the Founder.
create or replace function af_protect_founder_membership() returns trigger
language plpgsql as $$
declare
  founder_id uuid := af_founder_user_id();
begin
  if founder_id is not null and old.user_id = founder_id and af_current_user_id() is distinct from founder_id
     and (new.deleted_at is not null or new.status <> 'active') then
    raise exception 'founder_protected: the Founder cannot be removed or suspended' using errcode = 'AF001';
  end if;
  return new;
end
$$;
create trigger af_protect_founder_membership before update on memberships
  for each row execute function af_protect_founder_membership();
