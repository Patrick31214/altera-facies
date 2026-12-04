-- 0204 · Build 2: which permissions of the default role templates each built-in role has already been
-- offered. When a release adds a permission to a template (a new module), the API start-up grants it
-- to every built-in role of that template once; a permission the organization later removed was
-- already offered and is never added back (the organization's own choices win).

create table role_template_offers (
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
select af_standard_table('role_template_offers');
select af_tenant_rls('role_template_offers');
create unique index role_template_offers_once on role_template_offers (role_id, permission_key, scope_type);

-- Everything a built-in role holds or once held (removed rows included) counts as already offered.
insert into role_template_offers (role_id, organization_id, permission_key, scope_type)
select distinct rp.role_id, rp.organization_id, rp.permission_key, rp.scope_type
from role_permissions rp
join roles r on r.id = rp.role_id
where r.system_key is not null
on conflict do nothing;
