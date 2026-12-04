-- 0201 · Build 2 clinical core: patients (field-level encryption with blind indexes), contacts and
-- identity documents, consents, allergy/contraindication alerts, procedures, treatment sessions,
-- products, stock locations, lots and movements, clinical records with applications and
-- amendments, standardized patient photos and Beauty Plan drafts.
-- Identifiers and clinical free text are encrypted per field (AES-256-GCM, AAD table.column:id);
-- structured clinical facts (product, lot, quantity, region) stay queryable under RLS.

-- ── Patients ───────────────────────────────────────────────────────────────────────
create table patient_counters (
  organization_id uuid primary key references organizations (id),
  last_number int not null default 0
);
alter table patient_counters enable row level security;
create policy tenant_isolation on patient_counters using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));
create trigger af_no_delete before delete on patient_counters for each row execute function af_forbid_delete();

create table patients (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  primary_clinic_id uuid references clinics (id),
  -- human-friendly number per organization ("paciente 1042")
  record_number int not null,
  -- opaque reference used outside clinical screens (scan packages, logs): never a name
  subject_ref text not null check (subject_ref ~ '^[A-Za-z0-9_-]{16,64}$'),
  full_name_ciphertext text not null,
  -- {socialName, sex, gender, occupation, address{…}, emergencyContact{…}, notes…}
  profile_ciphertext text,
  birth_date_ciphertext text,
  birth_year smallint check (birth_year between 1900 and 2100),
  country char(2) not null default 'BR' check (country ~ '^[A-Z]{2}$'),
  preferred_locale text not null default 'pt-BR' check (preferred_locale in ('pt-BR', 'en', 'es')),
  status text not null default 'active' check (status in ('active', 'inactive', 'deceased')),
  source text,
  responsible_professional_id uuid references users (id),
  last_visit_at timestamptz,
  next_visit_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('patients');
select af_tenant_rls('patients');
create unique index patients_org_number on patients (organization_id, record_number);
create unique index patients_subject_ref on patients (subject_ref);
create index patients_org_created_idx on patients (organization_id, created_at desc, id desc) where deleted_at is null;
create index patients_org_clinic_idx on patients (organization_id, primary_clinic_id) where deleted_at is null;
create index patients_next_visit_idx on patients (organization_id, next_visit_at) where next_visit_at is not null and deleted_at is null;
create index patients_last_visit_idx on patients (organization_id, last_visit_at desc) where deleted_at is null;
create index patients_responsible_idx on patients (responsible_professional_id) where responsible_professional_id is not null;

-- Blind-index search terms (HMAC of normalised name prefixes): search without clear names.
create table patient_search_terms (
  patient_id uuid not null references patients (id),
  organization_id uuid not null references organizations (id),
  term bytea not null,
  primary key (organization_id, term, patient_id)
);
create index patient_search_terms_patient_idx on patient_search_terms (patient_id);
alter table patient_search_terms enable row level security;
create policy tenant_isolation on patient_search_terms using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));

create table patient_contacts (
  id uuid primary key default af_uuidv7(),
  patient_id uuid not null references patients (id),
  organization_id uuid not null references organizations (id),
  kind text not null check (kind in ('phone', 'email')),
  value_ciphertext text not null,
  value_bidx bytea not null,
  -- last digits / masked form for display without decrypting ("•••• 8888")
  hint text,
  label text,
  is_primary boolean not null default false,
  whatsapp boolean not null default false,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('patient_contacts');
select af_tenant_rls('patient_contacts');
create index patient_contacts_patient_idx on patient_contacts (patient_id) where deleted_at is null;
create index patient_contacts_bidx_idx on patient_contacts (organization_id, kind, value_bidx) where deleted_at is null;
create unique index patient_contacts_primary on patient_contacts (patient_id, kind) where is_primary and deleted_at is null;

create table patient_documents (
  id uuid primary key default af_uuidv7(),
  patient_id uuid not null references patients (id),
  organization_id uuid not null references organizations (id),
  country char(2) not null check (country ~ '^[A-Z]{2}$'),
  type text not null check (type ~ '^[a-z][a-z0-9_]*$'),
  value_ciphertext text not null,
  value_bidx bytea not null,
  hint text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('patient_documents');
select af_tenant_rls('patient_documents');
create index patient_documents_patient_idx on patient_documents (patient_id) where deleted_at is null;
create unique index patient_documents_unique on patient_documents (organization_id, country, type, value_bidx) where deleted_at is null;

-- Consents (LGPD): what the patient agreed to, when, how, and the evidence. Revocation is a
-- timestamp; nothing is overwritten.
create table patient_consents (
  id uuid primary key default af_uuidv7(),
  patient_id uuid not null references patients (id),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  purpose text not null check (purpose ~ '^[a-z][a-z0-9_]*$'),
  text_version text not null,
  method text not null check (method in ('attested', 'signed', 'portal')),
  session_id uuid,
  document_id uuid,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references users (id),
  revocation_reason text,
  recorded_by uuid references users (id),
  evidence jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('patient_consents');
select af_tenant_rls('patient_consents');
create index patient_consents_patient_idx on patient_consents (patient_id, purpose, granted_at desc) where deleted_at is null;
create index patient_consents_org_idx on patient_consents (organization_id);
create index patient_consents_session_idx on patient_consents (session_id) where session_id is not null;

-- Allergies, contraindications, conditions and medications (alerts shown before any procedure).
create table patient_alerts (
  id uuid primary key default af_uuidv7(),
  patient_id uuid not null references patients (id),
  organization_id uuid not null references organizations (id),
  kind text not null check (kind in ('allergy', 'contraindication', 'condition', 'medication')),
  severity text not null default 'moderate' check (severity in ('low', 'moderate', 'high', 'critical')),
  -- product kinds / substances this alert blocks (e.g. {'hyaluronic_acid','lidocaine'})
  blocks text[] not null default '{}',
  description_ciphertext text not null,
  source text not null default 'manual' check (source in ('manual', 'anamnesis', 'portal', 'import')),
  source_id uuid,
  active boolean not null default true,
  recorded_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('patient_alerts');
select af_tenant_rls('patient_alerts');
create index patient_alerts_patient_idx on patient_alerts (patient_id) where active and deleted_at is null;
create index patient_alerts_org_idx on patient_alerts (organization_id);

-- ── Procedures and products ────────────────────────────────────────────────────────
create table procedures (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  name text not null check (length(name) between 1 and 160),
  category text not null default 'other' check (category in ('toxin', 'filler', 'biostimulator', 'skin', 'thread', 'peel', 'laser', 'consultation', 'follow_up', 'other')),
  duration_minutes int not null default 60 check (duration_minutes between 5 and 600),
  buffer_minutes int not null default 0 check (buffer_minutes between 0 and 240),
  price_cents bigint check (price_cents >= 0),
  currency char(3) check (currency ~ '^[A-Z]{3}$'),
  consent_template_key text,
  care_protocol_key text,
  color text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint procedures_price_currency check ((price_cents is null) = (currency is null))
);
select af_standard_table('procedures');
select af_tenant_rls('procedures');
create unique index procedures_org_name on procedures (organization_id, lower(name)) where deleted_at is null;

create table products (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  kind text not null check (kind in ('toxin', 'filler', 'biostimulator', 'hyaluronidase', 'skinbooster', 'anesthetic', 'other')),
  name text not null check (length(name) between 1 and 160),
  manufacturer text,
  registration text,
  -- the unit lots are counted in: 'U' (toxin units), 'ml' or 'vial'
  stock_unit text not null check (stock_unit in ('U', 'ml', 'vial')),
  -- how much of stock_unit one sealed package holds (100 U per vial, 1 ml per syringe)
  quantity_per_package numeric(12, 3) not null check (quantity_per_package > 0),
  -- once opened, the package must be used within this many hours (reconstituted toxin)
  opened_stability_hours int check (opened_stability_hours > 0),
  min_stock_packages int not null default 0 check (min_stock_packages >= 0),
  reorder_packages int not null default 0 check (reorder_packages >= 0),
  preferred_supplier_id uuid,
  substances text[] not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('products');
select af_tenant_rls('products');
create unique index products_org_name on products (organization_id, lower(name)) where deleted_at is null;
create index products_org_kind_idx on products (organization_id, kind) where deleted_at is null;

create table stock_locations (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  name text not null check (length(name) between 1 and 120),
  refrigerated boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('stock_locations');
select af_tenant_rls('stock_locations');
create unique index stock_locations_name on stock_locations (clinic_id, lower(name)) where deleted_at is null;
create index stock_locations_org_idx on stock_locations (organization_id);

create table stock_lots (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  product_id uuid not null references products (id),
  code text not null check (length(code) between 1 and 80),
  -- normalised for matching what professionals dictate ("ab 12-34" = "AB1234")
  code_normalized text not null,
  expires_on date not null,
  location_id uuid references stock_locations (id),
  quantity_received numeric(14, 3) not null check (quantity_received > 0),
  quantity_remaining numeric(14, 3) not null check (quantity_remaining >= 0),
  packages_received int not null check (packages_received >= 0),
  packages_sealed int not null check (packages_sealed >= 0),
  unit_cost_cents bigint check (unit_cost_cents >= 0),
  currency char(3) check (currency ~ '^[A-Z]{3}$'),
  supplier_id uuid,
  purchase_order_id uuid,
  received_at timestamptz not null default now(),
  status text not null default 'active' check (status in ('active', 'depleted', 'quarantined', 'recalled', 'discarded')),
  notes text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint stock_lots_cost_currency check ((unit_cost_cents is null) = (currency is null)),
  constraint stock_lots_remaining_le_received check (quantity_remaining <= quantity_received)
);
select af_standard_table('stock_lots');
select af_tenant_rls('stock_lots');
create unique index stock_lots_clinic_product_code on stock_lots (clinic_id, product_id, code_normalized) where deleted_at is null;
create index stock_lots_fefo_idx on stock_lots (clinic_id, product_id, expires_on, id) where status = 'active' and deleted_at is null;
create index stock_lots_code_idx on stock_lots (organization_id, code_normalized);
create index stock_lots_expiry_idx on stock_lots (organization_id, expires_on) where status = 'active' and deleted_at is null;
create index stock_lots_product_idx on stock_lots (product_id);
create index stock_lots_location_idx on stock_lots (location_id) where location_id is not null;

-- Every stock change, append-only (the lot's remaining quantity is maintained with it).
create table stock_movements (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  lot_id uuid not null references stock_lots (id),
  product_id uuid not null references products (id),
  kind text not null check (kind in ('receipt', 'application', 'adjustment', 'transfer_in', 'transfer_out', 'discard', 'expiry', 'reversal')),
  quantity numeric(14, 3) not null,
  packages int not null default 0,
  reason text,
  source_type text,
  source_id uuid,
  reverses_id uuid references stock_movements (id),
  performed_by uuid references users (id),
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  created_by uuid
);
create trigger af_append_only before update or delete on stock_movements for each row execute function af_forbid_mutation();
alter table stock_movements enable row level security;
create policy tenant_isolation on stock_movements using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));
create index stock_movements_lot_idx on stock_movements (lot_id, occurred_at desc);
create index stock_movements_clinic_idx on stock_movements (clinic_id, occurred_at desc, id desc);
create index stock_movements_product_idx on stock_movements (product_id, occurred_at desc);
create index stock_movements_source_idx on stock_movements (source_type, source_id) where source_id is not null;
create index stock_movements_org_idx on stock_movements (organization_id, occurred_at desc);

-- ── Treatment sessions and records ─────────────────────────────────────────────────
create table treatment_sessions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  -- "sessão 3" of this patient
  number int not null,
  professional_id uuid references users (id),
  procedure_id uuid references procedures (id),
  appointment_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz,
  status text not null default 'scheduled' check (status in ('scheduled', 'in_progress', 'completed', 'cancelled', 'no_show')),
  procedure_summary text,
  notes_ciphertext text,
  checklist jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint treatment_sessions_times check (ends_at is null or ends_at > starts_at)
);
select af_standard_table('treatment_sessions');
select af_tenant_rls('treatment_sessions');
create unique index treatment_sessions_patient_number on treatment_sessions (patient_id, number);
create index treatment_sessions_clinic_day_idx on treatment_sessions (clinic_id, starts_at, id) where deleted_at is null;
create index treatment_sessions_patient_idx on treatment_sessions (patient_id, starts_at desc) where deleted_at is null;
create index treatment_sessions_professional_idx on treatment_sessions (professional_id, starts_at) where deleted_at is null;
create index treatment_sessions_appointment_idx on treatment_sessions (appointment_id) where appointment_id is not null;
create index treatment_sessions_org_idx on treatment_sessions (organization_id, starts_at desc);

-- The record (prontuário) of a session. Once signed it is never changed (a trigger enforces it):
-- corrections are amendments.
create table clinical_records (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  session_id uuid references treatment_sessions (id),
  professional_id uuid not null references users (id),
  status text not null default 'draft' check (status in ('draft', 'signed')),
  -- {notes, intercurrences[], returnDate, returnInDays, transcript?, checklist…}
  content_ciphertext text not null,
  content_hash char(64),
  intercurrence boolean not null default false,
  return_on date,
  signed_at timestamptz,
  signed_by uuid references users (id),
  signature_id uuid,
  source text not null default 'manual' check (source in ('manual', 'dictation', 'ai_proposal', 'import')),
  ai_proposal_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('clinical_records');
select af_tenant_rls('clinical_records');
create index clinical_records_patient_idx on clinical_records (patient_id, created_at desc) where deleted_at is null;
create index clinical_records_session_idx on clinical_records (session_id) where session_id is not null;
create index clinical_records_professional_idx on clinical_records (professional_id, created_at desc);
create index clinical_records_return_idx on clinical_records (organization_id, return_on) where return_on is not null;
create index clinical_records_clinic_idx on clinical_records (clinic_id, created_at desc);

create or replace function af_protect_signed_record() returns trigger
language plpgsql as $$
begin
  if old.status = 'signed' then
    if new.content_ciphertext is distinct from old.content_ciphertext
       or new.status is distinct from old.status
       or new.patient_id is distinct from old.patient_id
       or new.session_id is distinct from old.session_id
       or new.professional_id is distinct from old.professional_id
       or new.signed_at is distinct from old.signed_at
       or new.signed_by is distinct from old.signed_by
       or new.content_hash is distinct from old.content_hash
       or (new.deleted_at is not null and old.deleted_at is null) then
      raise exception 'signed records cannot be changed; add an amendment' using errcode = 'AF201';
    end if;
  end if;
  return new;
end
$$;
create trigger af_protect_signed before update on clinical_records for each row execute function af_protect_signed_record();

create table record_applications (
  id uuid primary key default af_uuidv7(),
  record_id uuid not null references clinical_records (id),
  organization_id uuid not null references organizations (id),
  position int not null,
  product_id uuid references products (id),
  product_kind text not null check (product_kind in ('toxin', 'filler', 'biostimulator', 'hyaluronidase', 'skinbooster', 'anesthetic', 'other')),
  product_name text,
  lot_id uuid references stock_lots (id),
  lot_code text,
  region_id text not null check (region_id ~ '^[a-z][a-z0-9_]*$'),
  side text not null default 'midline' check (side in ('left', 'right', 'bilateral', 'midline')),
  quantity numeric(12, 3) not null check (quantity > 0),
  unit text not null check (unit in ('U', 'ml', 'vial')),
  depth text,
  technique text,
  planned_point_id uuid,
  stock_movement_id uuid references stock_movements (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('record_applications');
select af_tenant_rls('record_applications');
create unique index record_applications_position on record_applications (record_id, position) where deleted_at is null;
create index record_applications_lot_idx on record_applications (lot_id) where lot_id is not null;
create index record_applications_product_idx on record_applications (product_id) where product_id is not null;
create index record_applications_org_idx on record_applications (organization_id, created_at desc);
create index record_applications_movement_idx on record_applications (stock_movement_id) where stock_movement_id is not null;

-- Applications of a signed record are frozen with it.
create or replace function af_protect_signed_applications() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from clinical_records r where r.id = coalesce(new.record_id, old.record_id) and r.status = 'signed') then
    if tg_op = 'INSERT' or new.quantity is distinct from old.quantity or new.lot_id is distinct from old.lot_id
       or new.product_id is distinct from old.product_id or new.region_id is distinct from old.region_id
       or new.side is distinct from old.side or new.unit is distinct from old.unit
       or (new.deleted_at is not null and old.deleted_at is null) then
      raise exception 'applications of a signed record cannot be changed; add an amendment' using errcode = 'AF201';
    end if;
  end if;
  return new;
end
$$;
create trigger af_protect_signed before insert or update on record_applications for each row execute function af_protect_signed_applications();

create table record_amendments (
  id uuid primary key default af_uuidv7(),
  record_id uuid not null references clinical_records (id),
  organization_id uuid not null references organizations (id),
  author_id uuid not null references users (id),
  reason text not null check (length(reason) between 3 and 500),
  content_ciphertext text not null,
  content_hash char(64) not null,
  signed_at timestamptz,
  signature_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('record_amendments');
select af_tenant_rls('record_amendments');
create index record_amendments_record_idx on record_amendments (record_id, created_at);
create index record_amendments_org_idx on record_amendments (organization_id);

-- ── Standardized photos ────────────────────────────────────────────────────────────
create table patient_photos (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  patient_id uuid not null references patients (id),
  session_id uuid references treatment_sessions (id),
  object_id uuid not null references stored_objects (id),
  kind text not null default 'standardized' check (kind in ('standardized', 'clinical', 'incident', 'document')),
  angle text not null check (angle in ('front', 'left_45', 'right_45', 'left_profile', 'right_profile', 'top', 'bottom', 'other')),
  expression text not null default 'neutral' check (expression in ('neutral', 'smile', 'frown', 'raised_brows', 'eyes_closed', 'pucker', 'squint', 'other')),
  taken_at timestamptz not null,
  consent_id uuid references patient_consents (id),
  capture jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('patient_photos');
select af_tenant_rls('patient_photos');
create index patient_photos_patient_idx on patient_photos (patient_id, kind, taken_at desc, id desc) where deleted_at is null;
create index patient_photos_session_idx on patient_photos (session_id) where session_id is not null;
create unique index patient_photos_object on patient_photos (object_id);
create index patient_photos_org_idx on patient_photos (organization_id);

-- ── Beauty Plans ───────────────────────────────────────────────────────────────────
create table beauty_plans (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  professional_id uuid not null references users (id),
  status text not null default 'draft' check (status in ('draft', 'sent', 'viewed', 'accepted', 'declined', 'expired', 'cancelled')),
  title text not null check (length(title) between 1 and 160),
  -- {intro, goals[], considerations, closingNote}
  content_ciphertext text not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  total_cents bigint not null default 0 check (total_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  valid_until date,
  version int not null default 1,
  sent_at timestamptz,
  viewed_at timestamptz,
  decided_at timestamptz,
  ai_proposal_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint beauty_plans_discount check (discount_cents <= total_cents)
);
select af_standard_table('beauty_plans');
select af_tenant_rls('beauty_plans');
create index beauty_plans_patient_idx on beauty_plans (patient_id, created_at desc) where deleted_at is null;
create index beauty_plans_clinic_idx on beauty_plans (clinic_id, status, created_at desc) where deleted_at is null;
create index beauty_plans_org_idx on beauty_plans (organization_id, created_at desc);
create index beauty_plans_professional_idx on beauty_plans (professional_id);

create table beauty_plan_items (
  id uuid primary key default af_uuidv7(),
  plan_id uuid not null references beauty_plans (id),
  organization_id uuid not null references organizations (id),
  position int not null,
  title text not null check (length(title) between 1 and 160),
  description text,
  procedure_id uuid references procedures (id),
  product_kind text check (product_kind in ('toxin', 'filler', 'biostimulator', 'hyaluronidase', 'skinbooster', 'anesthetic', 'other')),
  region_ids text[] not null default '{}',
  quantity numeric(12, 3),
  unit text check (unit in ('U', 'ml', 'vial')),
  planned_for date,
  sessions int not null default 1 check (sessions between 1 and 50),
  price_cents bigint not null check (price_cents >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('beauty_plan_items');
select af_tenant_rls('beauty_plan_items');
create unique index beauty_plan_items_position on beauty_plan_items (plan_id, position) where deleted_at is null;
create index beauty_plan_items_org_idx on beauty_plan_items (organization_id);
create index beauty_plan_items_procedure_idx on beauty_plan_items (procedure_id) where procedure_id is not null;

-- Foreign keys used for lookups and cascading checks are indexed.
create index clinical_records_signed_by_idx on clinical_records (signed_by) where signed_by is not null;
create index patient_alerts_recorded_by_idx on patient_alerts (recorded_by) where recorded_by is not null;
create index patient_consents_clinic_idx on patient_consents (clinic_id) where clinic_id is not null;
create index patient_consents_recorded_by_idx on patient_consents (recorded_by) where recorded_by is not null;
create index patient_consents_revoked_by_idx on patient_consents (revoked_by) where revoked_by is not null;
create index patient_photos_clinic_idx on patient_photos (clinic_id) where clinic_id is not null;
create index patient_photos_consent_idx on patient_photos (consent_id) where consent_id is not null;
create index patients_primary_clinic_idx on patients (primary_clinic_id) where primary_clinic_id is not null;
create index record_amendments_author_idx on record_amendments (author_id);
create index stock_movements_performed_by_idx on stock_movements (performed_by) where performed_by is not null;
create index stock_movements_reverses_idx on stock_movements (reverses_id) where reverses_id is not null;
create index treatment_sessions_procedure_idx on treatment_sessions (procedure_id) where procedure_id is not null;

grant select, insert, update on patient_counters, patients, patient_search_terms, patient_contacts, patient_documents,
  patient_consents, patient_alerts, procedures, products, stock_locations, stock_lots, treatment_sessions,
  clinical_records, record_applications, record_amendments, patient_photos, beauty_plans, beauty_plan_items to af_app;
grant select, insert on stock_movements to af_app;
-- Search terms are a derived index: rewritten (delete + insert) when a name changes.
grant delete on patient_search_terms to af_app;
