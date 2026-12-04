-- 0220 · Build 2 Anamnesis: the organization's anamnesis forms (versioned: a published version never
-- changes, a new version supersedes it) and each patient's answers. Answers are clinical content and are
-- encrypted per field (answers_ciphertext); a completed answer set is never edited: a correction (LGPD
-- art. 18, III) creates a new set that supersedes it, keeping the old one for the record.

create table anamnesis_forms (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- the built-in template it was installed from (null for the organization's own forms)
  template_key text check (template_key ~ '^[a-z][a-z0-9_]*$'),
  name text not null check (length(name) between 2 and 160),
  -- the version used for new answers, and the latest version (may be a draft)
  published_version_id uuid,
  latest_version_id uuid,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('anamnesis_forms');
select af_tenant_rls('anamnesis_forms');
create index anamnesis_forms_org_idx on anamnesis_forms (organization_id, name, id) where deleted_at is null;
create unique index anamnesis_forms_template on anamnesis_forms (organization_id, template_key) where template_key is not null and deleted_at is null;
create unique index anamnesis_forms_default on anamnesis_forms (organization_id) where is_default and deleted_at is null;

create table anamnesis_form_versions (
  id uuid primary key default af_uuidv7(),
  form_id uuid not null references anamnesis_forms (id),
  organization_id uuid not null references organizations (id),
  number int not null check (number >= 1),
  status text not null default 'draft' check (status in ('draft', 'published', 'superseded', 'discarded')),
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  -- [{id, title, questions: [{id, kind, label, help?, required, options?, followUp?, alert?}]}]
  sections jsonb not null check (jsonb_typeof(sections) = 'array'),
  content_hash char(64) not null check (content_hash ~ '^[0-9a-f]{64}$'),
  published_at timestamptz,
  published_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint anamnesis_form_versions_published check ((status in ('published', 'superseded')) = (published_at is not null))
);
select af_standard_table('anamnesis_form_versions');
select af_tenant_rls('anamnesis_form_versions');
create unique index anamnesis_form_versions_number on anamnesis_form_versions (form_id, number);
create index anamnesis_form_versions_org_idx on anamnesis_form_versions (organization_id);

-- A published version is frozen: only its status may move on (published → superseded).
create or replace function af_protect_published_anamnesis_version() returns trigger
language plpgsql as $$
begin
  if old.status in ('published', 'superseded') and (
    new.sections is distinct from old.sections or new.content_hash is distinct from old.content_hash
    or new.locale is distinct from old.locale or new.number is distinct from old.number
    or new.form_id is distinct from old.form_id or new.published_at is distinct from old.published_at
  ) then
    raise exception 'a published anamnesis version never changes' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger af_protect_published before update on anamnesis_form_versions for each row execute function af_protect_published_anamnesis_version();

create table anamnesis_responses (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  patient_id uuid not null references patients (id),
  form_id uuid not null references anamnesis_forms (id),
  form_version_id uuid not null references anamnesis_form_versions (id),
  session_id uuid references treatment_sessions (id),
  status text not null default 'draft' check (status in ('draft', 'completed', 'superseded')),
  source text not null default 'staff' check (source in ('staff', 'portal')),
  -- {questionId: value} sealed with the field key (clinical content)
  answers_ciphertext text not null,
  -- non-sensitive summary flags used for the patient header (e.g. {"allergies": false, "anticoagulants": false})
  flags jsonb not null default '{}'::jsonb check (jsonb_typeof(flags) = 'object'),
  answered_count int not null default 0 check (answered_count >= 0),
  required_missing int not null default 0 check (required_missing >= 0),
  completed_at timestamptz,
  completed_by uuid references users (id),
  -- the set this one corrects (LGPD correction) and why
  supersedes_id uuid references anamnesis_responses (id),
  correction_reason text check (length(correction_reason) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint anamnesis_responses_completed check ((status in ('completed', 'superseded')) = (completed_at is not null))
);
select af_standard_table('anamnesis_responses');
select af_tenant_rls('anamnesis_responses');
create index anamnesis_responses_patient_idx on anamnesis_responses (patient_id, created_at desc, id desc) where deleted_at is null;
create index anamnesis_responses_org_idx on anamnesis_responses (organization_id);
create index anamnesis_responses_version_idx on anamnesis_responses (form_version_id);
create index anamnesis_responses_session_idx on anamnesis_responses (session_id) where session_id is not null;
create unique index anamnesis_responses_one_draft on anamnesis_responses (patient_id, form_id) where status = 'draft' and deleted_at is null;
create unique index anamnesis_responses_supersedes on anamnesis_responses (supersedes_id) where supersedes_id is not null;

-- A completed answer set never changes (corrections supersede it): only status/supersession may move.
create or replace function af_protect_completed_anamnesis() returns trigger
language plpgsql as $$
begin
  if old.status in ('completed', 'superseded') and (
    new.answers_ciphertext is distinct from old.answers_ciphertext or new.flags is distinct from old.flags
    or new.form_version_id is distinct from old.form_version_id or new.patient_id is distinct from old.patient_id
    or new.completed_at is distinct from old.completed_at or new.completed_by is distinct from old.completed_by
  ) then
    raise exception 'a completed anamnesis never changes: record a correction' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger af_protect_completed before update on anamnesis_responses for each row execute function af_protect_completed_anamnesis();
