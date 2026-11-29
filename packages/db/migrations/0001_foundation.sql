-- 0001 · Foundation: roles, id generation, row stamping, soft-delete enforcement,
-- row-level-security helpers and monthly partition management.

-- Runtime role. The API and worker connect as a LOGIN role that is a member of af_app;
-- af_app never owns tables, so row-level security always applies to it.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'af_app') then
    create role af_app nologin;
  end if;
end
$$;

grant usage on schema public to af_app;

-- UUIDv7 (RFC 9562): 48-bit unix-ms timestamp, version 7, variant 10, random tail.
create or replace function af_uuidv7() returns uuid
language sql volatile parallel safe as $$
  select encode(
    set_bit(
      set_bit(
        overlay(uuid_send(gen_random_uuid())
          placing substring(int8send(floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from 3)
          from 1 for 6),
        52, 1),
      53, 1),
    'hex')::uuid
$$;

-- Request context (set with SET LOCAL / set_config(..., true) per transaction by the app).
create or replace function af_current_user_id() returns uuid
language sql stable parallel safe as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

create or replace function af_current_org_id() returns uuid
language sql stable parallel safe as $$
  select nullif(current_setting('app.org_id', true), '')::uuid
$$;

create or replace function af_current_scope() returns text
language sql stable parallel safe as $$
  select coalesce(nullif(current_setting('app.scope', true), ''), 'tenant')
$$;

-- Tenant isolation predicate used by every RLS policy. Default deny: with no context,
-- nothing is visible. 'platform' scope is set only after the permission engine
-- authorised a platform-scoped action; 'system' only by internal jobs and migrations.
create or replace function af_rls_allows(org uuid) returns boolean
language sql stable parallel safe as $$
  select af_current_scope() in ('platform', 'system')
      or (org is not null and org = af_current_org_id())
$$;

-- Stamps created/updated metadata and protects immutable columns.
create or replace function af_stamp() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := new.created_at;
    new.created_by := coalesce(new.created_by, af_current_user_id());
    new.updated_by := coalesce(new.updated_by, new.created_by);
  else
    if new.id is distinct from old.id then
      raise exception 'id is immutable' using errcode = 'AF002';
    end if;
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.updated_at := now();
    new.updated_by := coalesce(af_current_user_id(), new.updated_by);
    if new.deleted_at is not null and old.deleted_at is null then
      new.deleted_by := coalesce(new.deleted_by, af_current_user_id());
    elsif new.deleted_at is null and old.deleted_at is not null then
      -- restore: the deletion metadata is cleared; the audit log keeps the history.
      new.deleted_by := null;
      new.deletion_reason := null;
    end if;
  end if;
  return new;
end
$$;

-- Nothing is ever hard-deleted (law 3). Secret tables simply do not get this trigger.
create or replace function af_forbid_delete() returns trigger
language plpgsql as $$
begin
  raise exception 'hard delete is forbidden on %; use soft delete', tg_table_name using errcode = 'AF003';
end
$$;

-- Append-only tables (audit log, ledgers, click streams).
create or replace function af_forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = 'AF004';
end
$$;

-- Attaches the standard triggers to a table with the standard columns.
create or replace function af_standard_table(tbl regclass, allow_hard_delete boolean default false) returns void
language plpgsql as $$
begin
  execute format('create trigger af_stamp before insert or update on %s for each row execute function af_stamp()', tbl);
  if not allow_hard_delete then
    execute format('create trigger af_no_delete before delete on %s for each row execute function af_forbid_delete()', tbl);
  end if;
  execute format(
    'alter table %s add constraint %I check ((deleted_at is null and deleted_by is null and deletion_reason is null) or deleted_at is not null)',
    tbl, replace(tbl::text, '.', '_') || '_soft_delete_consistent');
end
$$;

-- Enables tenant RLS on a table with an organization_id column.
create or replace function af_tenant_rls(tbl regclass) returns void
language plpgsql as $$
begin
  execute format('alter table %s enable row level security', tbl);
  execute format(
    'create policy tenant_isolation on %s using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id))',
    tbl);
end
$$;

-- Creates monthly range partitions <parent>_yYYYYmMM for [now - back, now + ahead] months.
create or replace function af_ensure_monthly_partitions(parent regclass, months_back int default 1, months_ahead int default 3)
returns int
language plpgsql as $$
declare
  start_month date := date_trunc('month', now() - make_interval(months => months_back))::date;
  m date;
  part_name text;
  created int := 0;
  base text := (select relname from pg_class where oid = parent);
begin
  for i in 0 .. (months_back + months_ahead) loop
    m := (start_month + make_interval(months => i))::date;
    part_name := format('%s_y%sm%s', base, to_char(m, 'YYYY'), to_char(m, 'MM'));
    if to_regclass(part_name) is null then
      execute format('create table %I partition of %s for values from (%L) to (%L)',
        part_name, parent, m, (m + interval '1 month')::date);
      created := created + 1;
    end if;
  end loop;
  return created;
end
$$;
