-- 0271 · Build 2 Emergency Assist: the clinic's emergency protocols (versioned; a version is usable only
-- after the clinic's medical lead approved it, and an approved version never changes), referral contacts,
-- escalation settings, and incidents with their timeline. Incident ids and event ids are generated on the
-- device (UUIDv7) so they can be recorded offline and synced idempotently.

create table emergency_protocols (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  -- the default pack template it was installed from (null for the clinic's own protocols)
  template_key text check (template_key ~ '^[a-z][a-z0-9_]*$'),
  position int not null default 0,
  -- the version in use (approved) and the latest version (may be a draft awaiting approval)
  approved_version_id uuid,
  latest_version_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('emergency_protocols');
select af_tenant_rls('emergency_protocols');
create index emergency_protocols_clinic_idx on emergency_protocols (clinic_id, position, id) where deleted_at is null;
create unique index emergency_protocols_template on emergency_protocols (clinic_id, template_key) where template_key is not null and deleted_at is null;
create index emergency_protocols_org_idx on emergency_protocols (organization_id);

create table emergency_protocol_versions (
  id uuid primary key default af_uuidv7(),
  protocol_id uuid not null references emergency_protocols (id),
  organization_id uuid not null references organizations (id),
  number int not null check (number >= 1),
  status text not null default 'draft' check (status in ('draft', 'approved', 'superseded', 'discarded')),
  title text not null check (length(title) between 2 and 160),
  summary text check (length(summary) <= 1000),
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  -- [{id, kind, title, detail, instructions[], records?, critical?, repeatEverySeconds?}]
  steps jsonb not null check (jsonb_typeof(steps) = 'array'),
  -- sources and the educational notice shown with the protocol
  references_text text,
  template_key text,
  template_version int,
  content_hash char(64) not null check (content_hash ~ '^[0-9a-f]{64}$'),
  approved_at timestamptz,
  approved_by uuid references users (id),
  approval_note text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint emergency_protocol_versions_approval check ((status in ('approved', 'superseded')) = (approved_at is not null and approved_by is not null))
);
select af_standard_table('emergency_protocol_versions');
select af_tenant_rls('emergency_protocol_versions');
create unique index emergency_protocol_versions_number on emergency_protocol_versions (protocol_id, number);
create index emergency_protocol_versions_org_idx on emergency_protocol_versions (organization_id);
create index emergency_protocol_versions_approved_by_idx on emergency_protocol_versions (approved_by) where approved_by is not null;

-- An approved (or superseded) version is a fixed clinical text: only its status may move to superseded.
create or replace function af_protect_approved_protocol_version() returns trigger
language plpgsql as $$
begin
  if old.status in ('approved', 'superseded') then
    if new.steps is distinct from old.steps
       or new.title is distinct from old.title
       or new.summary is distinct from old.summary
       or new.references_text is distinct from old.references_text
       or new.content_hash is distinct from old.content_hash
       or new.approved_at is distinct from old.approved_at
       or new.approved_by is distinct from old.approved_by
       or new.number is distinct from old.number
       or (old.status = 'superseded' and new.status <> 'superseded')
       or (old.status = 'approved' and new.status not in ('approved', 'superseded')) then
      raise exception 'approved protocol versions cannot be changed; create a new version' using errcode = 'AF271';
    end if;
  end if;
  return new;
end
$$;
create trigger af_protect_approved before update on emergency_protocol_versions for each row execute function af_protect_approved_protocol_version();

alter table emergency_protocols add constraint emergency_protocols_approved_fk foreign key (approved_version_id) references emergency_protocol_versions (id);
alter table emergency_protocols add constraint emergency_protocols_latest_fk foreign key (latest_version_id) references emergency_protocol_versions (id);
create index emergency_protocols_approved_idx on emergency_protocols (approved_version_id) where approved_version_id is not null;
create index emergency_protocols_latest_idx on emergency_protocols (latest_version_id) where latest_version_id is not null;

create table emergency_referral_contacts (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  kind text not null check (kind in ('emergency_service', 'hospital', 'specialist', 'other')),
  name text not null check (length(name) between 2 and 160),
  role text not null check (length(role) between 1 and 160),
  -- E.164 (a public service number such as SAMU 192 is stored as dialled: "192")
  phone text not null check (phone ~ '^(\+[1-9][0-9]{6,14}|[0-9]{3,6})$'),
  is_primary boolean not null default false,
  notes text check (length(notes) <= 1000),
  position int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('emergency_referral_contacts');
select af_tenant_rls('emergency_referral_contacts');
create index emergency_referral_contacts_clinic_idx on emergency_referral_contacts (clinic_id, position, id) where deleted_at is null;
create unique index emergency_referral_contacts_primary on emergency_referral_contacts (clinic_id) where is_primary and deleted_at is null;
create index emergency_referral_contacts_org_idx on emergency_referral_contacts (organization_id);

-- Who is called, in order, when an incident starts (law 10: nobody is left alone).
create table emergency_settings (
  id uuid primary key default af_uuidv7(),
  clinic_id uuid not null references clinics (id),
  organization_id uuid not null references organizations (id),
  responder_user_ids uuid[] not null default '{}',
  escalation_minutes int not null default 3 check (escalation_minutes between 1 and 60),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('emergency_settings');
select af_tenant_rls('emergency_settings');
create unique index emergency_settings_clinic on emergency_settings (clinic_id) where deleted_at is null;
create index emergency_settings_org_idx on emergency_settings (organization_id);

create table emergency_incidents (
  -- generated on the device (UUIDv7), so the first PUT can come from an offline queue
  id uuid primary key,
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  protocol_id uuid not null references emergency_protocols (id),
  protocol_version_id uuid not null references emergency_protocol_versions (id),
  protocol_version text not null,
  patient_id uuid references patients (id),
  session_id uuid references treatment_sessions (id),
  started_at timestamptz not null,
  started_by uuid not null references users (id),
  -- region and product context ("lábio superior · AH 0,4 ml"): clinical, encrypted
  context_ciphertext text,
  -- sha256 of the header as first received (an idempotent replay must match it)
  header_hash char(64) not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  acknowledged_at timestamptz,
  acknowledged_by uuid references users (id),
  escalation_level int not null default 0,
  last_escalated_at timestamptz,
  closed_at timestamptz,
  closed_by uuid references users (id),
  outcome text check (outcome in ('resolved', 'referred', 'transferred', 'other')),
  outcome_note_ciphertext text,
  event_count int not null default 0,
  last_event_at timestamptz,
  source text not null default 'web' check (source in ('web', 'ios')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint emergency_incidents_closed check ((status = 'closed') = (closed_at is not null))
);
select af_standard_table('emergency_incidents');
select af_tenant_rls('emergency_incidents');
create index emergency_incidents_clinic_idx on emergency_incidents (clinic_id, started_at desc, id desc) where deleted_at is null;
create index emergency_incidents_open_idx on emergency_incidents (clinic_id, started_at desc) where status = 'open' and deleted_at is null;
create index emergency_incidents_patient_idx on emergency_incidents (patient_id, started_at desc) where patient_id is not null;
create index emergency_incidents_session_idx on emergency_incidents (session_id) where session_id is not null;
create index emergency_incidents_started_by_idx on emergency_incidents (started_by, started_at desc);
create index emergency_incidents_org_idx on emergency_incidents (organization_id, started_at desc);
create index emergency_incidents_protocol_idx on emergency_incidents (protocol_id);
create index emergency_incidents_version_idx on emergency_incidents (protocol_version_id);
create index emergency_incidents_ack_idx on emergency_incidents (acknowledged_by) where acknowledged_by is not null;
create index emergency_incidents_closed_by_idx on emergency_incidents (closed_by) where closed_by is not null;

-- The timeline: ids from the device. What happened never changes (a trigger enforces it); an entry made by
-- mistake can only be soft-deleted with a reason (and restored).
create table emergency_incident_events (
  id uuid primary key,
  incident_id uuid not null references emergency_incidents (id),
  organization_id uuid not null references organizations (id),
  kind text not null check (kind in ('started', 'step_completed', 'step_reopened', 'note', 'photo_attached', 'call_started', 'dose_given', 'acknowledged', 'escalated', 'ended')),
  step_id text check (length(step_id) <= 80),
  occurred_at timestamptz not null,
  elapsed_seconds numeric(12, 3) not null check (elapsed_seconds >= 0),
  note_ciphertext text,
  -- who did it (as recorded on the device) and who sent it
  recorded_by uuid references users (id),
  received_by uuid references users (id),
  -- dose_given: {productId, productName, lotId, lotCode, quantity, unit, stock: deducted|not_deducted, reason?}
  dose jsonb,
  stock_movement_id uuid references stock_movements (id),
  -- photo_attached: the incident photo file
  object_id uuid references stored_objects (id),
  -- call_started: the referral contact called
  contact_id uuid references emergency_referral_contacts (id),
  source text not null default 'web' check (source in ('web', 'ios', 'system')),
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('emergency_incident_events');
select af_tenant_rls('emergency_incident_events');
create index emergency_incident_events_incident_idx on emergency_incident_events (incident_id, occurred_at, id);
create index emergency_incident_events_org_idx on emergency_incident_events (organization_id, received_at desc);
create index emergency_incident_events_object_idx on emergency_incident_events (object_id) where object_id is not null;
create index emergency_incident_events_recorded_by_idx on emergency_incident_events (recorded_by) where recorded_by is not null;
create index emergency_incident_events_received_by_idx on emergency_incident_events (received_by) where received_by is not null;
create index emergency_incident_events_movement_idx on emergency_incident_events (stock_movement_id) where stock_movement_id is not null;
create index emergency_incident_events_contact_idx on emergency_incident_events (contact_id) where contact_id is not null;

create or replace function af_protect_incident_event() returns trigger
language plpgsql as $$
begin
  if new.id is distinct from old.id
     or new.incident_id is distinct from old.incident_id
     or new.organization_id is distinct from old.organization_id
     or new.kind is distinct from old.kind
     or new.step_id is distinct from old.step_id
     or new.occurred_at is distinct from old.occurred_at
     or new.elapsed_seconds is distinct from old.elapsed_seconds
     or new.note_ciphertext is distinct from old.note_ciphertext
     or new.recorded_by is distinct from old.recorded_by
     or new.received_by is distinct from old.received_by
     or new.dose is distinct from old.dose
     or new.stock_movement_id is distinct from old.stock_movement_id
     or new.object_id is distinct from old.object_id
     or new.contact_id is distinct from old.contact_id
     or new.received_at is distinct from old.received_at then
    raise exception 'incident timeline entries cannot be changed' using errcode = 'AF272';
  end if;
  return new;
end
$$;
create trigger af_protect_event before update on emergency_incident_events for each row execute function af_protect_incident_event();
