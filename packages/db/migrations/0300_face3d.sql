-- 0300 · Build 3B · 3D faces: reconstructions, their result files, and the licensed packs (anatomy layers,
-- built-in heads, AR layer packs). Face models are biometric, sensitive health data (law 17): measurement
-- summaries are encrypted per field, result files are stored encrypted in object storage, every table keeps
-- soft delete (law 3) and organisation isolation by row-level security.

-- ── Reconstructions ───────────────────────────────────────────────────────────────────────────
create table face_reconstructions (
  id uuid primary key default af_uuidv7(),
  -- null only for the platform's built-in reference heads (model_female, model_male).
  organization_id uuid references organizations (id),
  clinic_id uuid references clinics (id),
  source text not null check (source in ('patient_scan', 'patient_photos', 'model_female', 'model_male')),
  fidelity text check (fidelity in ('precise', 'estimated', 'reference')),
  state text not null default 'queued'
    check (state in ('queued', 'submitted', 'running', 'storing', 'succeeded', 'failed', 'cancelled')),
  stage text,
  progress real not null default 0 check (progress >= 0 and progress <= 1),
  engine_job_id text,
  attempts integer not null default 0,
  requested_by uuid references users (id),
  -- Inputs in object storage: [{"role": "front|left|right|scan", "objectId": "...", "sha256": "...", "byteSize": n}].
  inputs jsonb not null default '[]'::jsonb check (jsonb_typeof(inputs) = 'array'),
  error_code text,
  error_details jsonb,
  cpu_seconds numeric(12, 3),
  wall_seconds numeric(12, 3),
  accuracy_mm numeric(8, 3),
  -- AES-256-GCM (FieldEncryption) JSON: measurements, quality report, fit residuals. Bound to this row.
  summary_ct text,
  -- {"<layer id>": "available|installed|not_installed|incompatible"}: not sensitive.
  layer_status jsonb not null default '{}'::jsonb,
  anatomy_pack_sha256 text,
  builtin_pack_sha256 text,
  spend_ledger_id uuid,
  submitted_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  cancel_requested_at timestamptz,
  cancel_requested_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint face_reconstructions_owner check (
    (organization_id is null and source in ('model_female', 'model_male'))
    or (organization_id is not null and clinic_id is not null)
  )
);
select af_standard_table('face_reconstructions');
create index face_reconstructions_org_idx on face_reconstructions (organization_id, created_at desc, id desc);
create index face_reconstructions_clinic_idx on face_reconstructions (clinic_id, created_at desc, id desc) where clinic_id is not null;
create index face_reconstructions_active_idx on face_reconstructions (state, updated_at)
  where state in ('queued', 'submitted', 'running', 'storing') and deleted_at is null;
create index face_reconstructions_builtin_idx on face_reconstructions (source, finished_at desc)
  where organization_id is null and deleted_at is null;
create unique index face_reconstructions_engine_job on face_reconstructions (engine_job_id) where engine_job_id is not null;
create index face_reconstructions_requested_by_idx on face_reconstructions (requested_by) where requested_by is not null;
create index face_reconstructions_cancel_by_idx on face_reconstructions (cancel_requested_by) where cancel_requested_by is not null;

alter table face_reconstructions enable row level security;
-- Tenants see their own rows; everyone signed in may read the platform's built-in reference heads.
create policy tenant_read on face_reconstructions for select
  using (af_rls_allows(organization_id) or (organization_id is null and source in ('model_female', 'model_male')));
create policy tenant_insert on face_reconstructions for insert with check (af_rls_allows(organization_id));
create policy tenant_update on face_reconstructions for update
  using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));

-- ── Result files (head.glb, landmarks, measurements, regions, anatomy layers, …) ───────────────────
create table face_result_files (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  reconstruction_id uuid not null references face_reconstructions (id),
  name text not null check (name ~ '^[a-z0-9_]+(/[a-z0-9_]+)*\.[a-z0-9]+$'),
  content_type text not null,
  byte_size bigint not null check (byte_size >= 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- Platform object storage reference (encrypted at rest; served through short-lived signed URLs).
  storage_ref text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('face_result_files');
create unique index face_result_files_name on face_result_files (reconstruction_id, name) where deleted_at is null;
create index face_result_files_org_idx on face_result_files (organization_id) where organization_id is not null;

alter table face_result_files enable row level security;
create policy tenant_read on face_result_files for select
  using (
    af_rls_allows(organization_id)
    or (organization_id is null and exists (
      select 1 from face_reconstructions r
      where r.id = reconstruction_id and r.organization_id is null and r.source in ('model_female', 'model_male')))
  );
create policy tenant_insert on face_result_files for insert with check (af_rls_allows(organization_id));
create policy tenant_update on face_result_files for update
  using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));

-- ── Licensed packs ─────────────────────────────────────────────────────────────────────────────
-- kind = anatomy (af-anatomy-pack v1, target 'anatomy'), builtin_head (af-builtin-head v1, target
-- 'model_female' | 'model_male'), ar_layer (AR texture pack, target '<uvLayout>:<layer id>', e.g.
-- 'mediapipe_face_v1:muscles' baked by the engine or 'arkit_face_v1:muscles' uploaded for the iOS app).
create table face_packs (
  id uuid primary key default af_uuidv7(),
  kind text not null check (kind in ('anatomy', 'builtin_head', 'ar_layer')),
  target text not null check (target ~ '^[a-z0-9_]+(:[a-z0-9_]+)?$'),
  pack_key text,
  pack_version text,
  vendor text,
  licence jsonb not null default '{}'::jsonb,
  commercial_use boolean not null default false,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size bigint not null check (byte_size > 0),
  storage_ref text not null,
  file_name text,
  -- Verification report (engine or platform checks): files, checksums, licence, template, problems.
  verification jsonb,
  status text not null default 'uploaded'
    check (status in ('uploaded', 'verifying', 'verified', 'rejected', 'installing', 'installed', 'failed', 'retired')),
  error_code text,
  -- For ar_layer packs baked from an anatomy pack: the source pack.
  derived_from uuid references face_packs (id),
  verified_at timestamptz,
  installed_at timestamptz,
  installed_by uuid references users (id),
  retired_at timestamptz,
  retired_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint face_packs_installed_needs_licence check (status <> 'installed' or commercial_use)
);
select af_standard_table('face_packs');
create unique index face_packs_one_installed on face_packs (kind, target) where status = 'installed' and deleted_at is null;
create index face_packs_list_idx on face_packs (kind, target, created_at desc, id desc);
create index face_packs_sha_idx on face_packs (sha256);
create index face_packs_derived_idx on face_packs (derived_from) where derived_from is not null;
create index face_packs_installed_by_idx on face_packs (installed_by) where installed_by is not null;
create index face_packs_retired_by_idx on face_packs (retired_by) where retired_by is not null;
