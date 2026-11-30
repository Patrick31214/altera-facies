-- 0302 · Build 3B · the 3D modules on the clinical records (hand-off "clinical"): reconstructions of patients,
-- the Smart Face Map (planned points per session), Face AI analyses and Beauty Evolution comparisons.
-- Clinical content (products, quantities, findings, explanations, volumes) is encrypted per field (law 17).

alter table face_reconstructions
  add column patient_id uuid references patients (id),
  add column session_id uuid references treatment_sessions (id),
  add column consent_id uuid references patient_consents (id),
  -- The source upload of a TrueDepth scan (stored object of kind scan_package): one reconstruction per scan.
  add column scan_object_id uuid references stored_objects (id);
alter table face_reconstructions add constraint face_reconstructions_patient
  check (source not in ('patient_scan', 'patient_photos') or patient_id is not null);
create index face_reconstructions_patient_idx on face_reconstructions (patient_id, created_at desc, id desc) where patient_id is not null;
create index face_reconstructions_session_idx on face_reconstructions (session_id) where session_id is not null;
create index face_reconstructions_consent_idx on face_reconstructions (consent_id) where consent_id is not null;
create unique index face_reconstructions_scan on face_reconstructions (scan_object_id)
  where scan_object_id is not null and deleted_at is null and state <> 'failed' and state <> 'cancelled';

-- ── Smart Face Map ─────────────────────────────────────────────────────────────────────────────
create table face_planned_points (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  session_id uuid not null references treatment_sessions (id),
  -- The head the point was placed on (any head of the same topology shows it).
  reconstruction_id uuid references face_reconstructions (id),
  label text not null check (label ~ '^[A-Z][0-9]{1,3}$'),
  region_id text not null check (region_id ~ '^[a-z][a-z0-9_]*$'),
  side text not null check (side in ('left', 'right', 'bilateral', 'midline')),
  product_kind text not null check (product_kind ~ '^[a-z][a-z0-9_]*$'),
  product_id uuid references products (id),
  lot_id uuid references stock_lots (id),
  -- {"vertices":[a,b,c],"barycentric":[u,v,w],"depthMm":d} on the FLAME topology: not identifying.
  anchor jsonb not null,
  -- Sealed JSON: productName, quantity {value, unit}, depth, technique, lotCode, notes, targetMuscleId.
  content_ct text not null,
  status text not null default 'planned' check (status in ('planned', 'applied')),
  applied_record_id uuid references clinical_records (id),
  planned_by uuid references users (id),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('face_planned_points');
select af_tenant_rls('face_planned_points');
create index face_planned_points_session_idx on face_planned_points (session_id, position, id) where deleted_at is null;
create index face_planned_points_patient_idx on face_planned_points (patient_id, created_at desc);
create unique index face_planned_points_label on face_planned_points (session_id, label) where deleted_at is null;
create index face_planned_points_org_idx on face_planned_points (organization_id);
create index face_planned_points_clinic_idx on face_planned_points (clinic_id);
create index face_planned_points_recon_idx on face_planned_points (reconstruction_id) where reconstruction_id is not null;
create index face_planned_points_product_idx on face_planned_points (product_id) where product_id is not null;
create index face_planned_points_lot_idx on face_planned_points (lot_id) where lot_id is not null;
create index face_planned_points_record_idx on face_planned_points (applied_record_id) where applied_record_id is not null;
create index face_planned_points_by_idx on face_planned_points (planned_by) where planned_by is not null;

-- ── Face AI and Photo AI ─────────────────────────────────────────────────────────────────────────
create table face_analyses (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  kind text not null check (kind in ('face_ai', 'photo_check')),
  reconstruction_id uuid references face_reconstructions (id),
  -- {"front": photoId, "frown": photoId, …}: ids of patient_photos (no content).
  photo_ids jsonb not null default '{}'::jsonb check (jsonb_typeof(photo_ids) = 'object'),
  state text not null default 'queued' check (state in ('queued', 'running', 'succeeded', 'failed')),
  error_code text,
  -- Sealed JSON: the Face AI report (or the photo checks and alignments).
  report_ct text,
  -- Sealed text: the AI explanation, only after someone asked for it.
  explanation_ct text,
  explained_at timestamptz,
  requested_by uuid references users (id),
  spend_ledger_id uuid,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('face_analyses');
select af_tenant_rls('face_analyses');
create index face_analyses_patient_idx on face_analyses (patient_id, kind, created_at desc, id desc) where deleted_at is null;
create index face_analyses_org_idx on face_analyses (organization_id);
create index face_analyses_clinic_idx on face_analyses (clinic_id);
create index face_analyses_recon_idx on face_analyses (reconstruction_id) where reconstruction_id is not null;
create index face_analyses_requested_idx on face_analyses (requested_by) where requested_by is not null;
create index face_analyses_active_idx on face_analyses (state, updated_at) where state in ('queued', 'running');

-- ── Beauty Evolution (cached comparison of two heads of the same patient) ────────────────────────
create table face_comparisons (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  patient_id uuid not null references patients (id),
  baseline_id uuid not null references face_reconstructions (id),
  compare_id uuid not null references face_reconstructions (id),
  -- Sealed JSON: alignment, per-region volumes and displacements.
  summary_ct text not null,
  -- Per-vertex displacement (mm, float32) in encrypted object storage.
  displacement_ref uuid references stored_objects (id),
  method text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint face_comparisons_distinct check (baseline_id <> compare_id)
);
select af_standard_table('face_comparisons');
select af_tenant_rls('face_comparisons');
create unique index face_comparisons_pair on face_comparisons (baseline_id, compare_id, method) where deleted_at is null;
create index face_comparisons_patient_idx on face_comparisons (patient_id);
create index face_comparisons_org_idx on face_comparisons (organization_id);
create index face_comparisons_compare_idx on face_comparisons (compare_id);
create index face_comparisons_displacement_idx on face_comparisons (displacement_ref) where displacement_ref is not null;
