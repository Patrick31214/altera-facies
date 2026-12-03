-- 0205 · Build 2 sessions and photos: the clinic's Clinical Checklist template (before, during and after a
-- session), and the indexes the photo screens read (recent photo sessions of a unit; a patient's archived
-- photos, which can always be restored).

-- One template per organization (clinic_id null: the organization's default) and, optionally, one per unit
-- that overrides it. Items: [{key, phase, label?, required, position}] — built-in items carry no label (the
-- interface translates their key); the clinic's own items carry the text the clinic wrote.
create table clinical_checklist_templates (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 90),
  version int not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('clinical_checklist_templates');
select af_tenant_rls('clinical_checklist_templates');
create unique index clinical_checklist_templates_org on clinical_checklist_templates (organization_id) where clinic_id is null and deleted_at is null;
create unique index clinical_checklist_templates_clinic on clinical_checklist_templates (clinic_id) where clinic_id is not null and deleted_at is null;
create index clinical_checklist_templates_org_idx on clinical_checklist_templates (organization_id);

-- /fotos: a unit's recent photos, newest first (keyset on taken_at, id).
create index patient_photos_clinic_recent_idx on patient_photos (clinic_id, taken_at desc, id desc) where deleted_at is null;
-- A patient's archived photos (restorable), newest first.
create index patient_photos_archived_idx on patient_photos (patient_id, taken_at desc, id desc) where deleted_at is not null;
