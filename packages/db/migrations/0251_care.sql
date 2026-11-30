-- 0251 · Build 2 Care AI follow-up, day 0 to day 5: care protocols a human configured, the plan a
-- signed record starts, its scheduled check-ins and the assessments of the patient's replies
-- (red flags escalated to the named responsible professional, then to the managers).
-- Patient replies and AI explanations are encrypted per field (AES-256-GCM, AAD table.column:id).

create table care_protocols (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- procedures.care_protocol_key points here
  key text not null check (key ~ '^[a-z][a-z0-9_]*$'),
  name text not null check (length(name) between 1 and 120),
  description text,
  -- automatic match when the procedure names no protocol
  procedure_categories text[] not null default '{}',
  product_kinds text[] not null default '{}',
  active boolean not null default true,
  -- [{id, day, time "HH:MM", kind: instructions|checkin, text, quickReplies[], askPhoto, templateKey}]
  steps jsonb not null default '[]'::jsonb,
  -- [{category, keywords[]}]: words that always escalate, even without the AI
  red_flag_rules jsonb not null default '[]'::jsonb,
  -- the pre-approved holding message the patient receives on a red flag ({emergencyPhone} placeholder)
  holding_message text not null,
  -- pre-approved answers to the patient (the AI classifies; it never writes to the patient)
  ok_reply text not null,
  attention_reply text not null,
  photo_reply text not null,
  -- minutes before an unacknowledged red flag escalates to the managers
  ack_minutes int not null default 10 check (ack_minutes between 1 and 240),
  ai_triage boolean not null default true,
  version int not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('care_protocols');
select af_tenant_rls('care_protocols');
create unique index care_protocols_org_key on care_protocols (organization_id, key) where deleted_at is null;

create table care_plans (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  record_id uuid not null references clinical_records (id),
  session_id uuid references treatment_sessions (id),
  protocol_id uuid not null references care_protocols (id),
  protocol_version int not null,
  -- the protocol as it was when the plan started (later edits never change a running plan)
  protocol_snapshot jsonb not null,
  responsible_user_id uuid not null references users (id),
  -- pending_signature → starting (record signed) → active → completed; or no_consent, expired, cancelled
  status text not null default 'pending_signature' check (status in ('pending_signature', 'starting', 'active', 'completed', 'cancelled', 'no_consent', 'expired')),
  procedure_at timestamptz not null,
  activated_at timestamptz,
  materialized_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references users (id),
  cancel_reason text,
  conversation_id uuid references conversations (id),
  alert_level text not null default 'none' check (alert_level in ('none', 'attention', 'urgent')),
  open_alerts int not null default 0,
  last_reply_at timestamptz,
  next_checkin_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('care_plans');
select af_tenant_rls('care_plans');
create unique index care_plans_record on care_plans (record_id) where deleted_at is null;
create index care_plans_clinic_idx on care_plans (clinic_id, status, procedure_at desc, id desc) where deleted_at is null;
create index care_plans_patient_idx on care_plans (patient_id, procedure_at desc) where deleted_at is null;
create index care_plans_responsible_idx on care_plans (responsible_user_id, status) where deleted_at is null;
create index care_plans_starting_idx on care_plans (activated_at) where status = 'starting' and deleted_at is null;
create index care_plans_org_idx on care_plans (organization_id);

create table care_checkins (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  plan_id uuid not null references care_plans (id),
  step_id text not null,
  day smallint not null check (day between 0 and 60),
  kind text not null check (kind in ('instructions', 'checkin')),
  scheduled_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'sending', 'sent', 'answered', 'skipped', 'failed', 'cancelled')),
  message_id uuid references messages (id),
  channel text,
  sent_at timestamptz,
  answered_at timestamptz,
  skip_reason text,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('care_checkins');
select af_tenant_rls('care_checkins');
create unique index care_checkins_step on care_checkins (plan_id, step_id) where deleted_at is null;
create index care_checkins_due_idx on care_checkins (scheduled_at) where status = 'scheduled' and deleted_at is null;
create index care_checkins_clinic_day_idx on care_checkins (clinic_id, scheduled_at) where deleted_at is null;

-- What the patient answered and how it was classified (the AI classifies and explains; it never
-- diagnoses). Attention and urgent levels are alerts a named human acknowledges.
create table care_assessments (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  plan_id uuid not null references care_plans (id),
  patient_id uuid not null references patients (id),
  message_id uuid references messages (id),
  checkin_id uuid references care_checkins (id),
  level text not null check (level in ('ok', 'attention', 'urgent')),
  categories text[] not null default '{}',
  -- ai · rule (red-flag words) · photo (a picture for the professional) · fallback (AI unavailable)
  source text not null check (source in ('ai', 'rule', 'photo', 'fallback')),
  explanation_ciphertext text,
  model text,
  cost_cents bigint not null default 0,
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  assigned_user_id uuid references users (id),
  escalation_level smallint not null default 0 check (escalation_level between 0 and 3),
  escalated_at timestamptz,
  next_escalation_at timestamptz,
  acknowledged_by uuid references users (id),
  acknowledged_at timestamptz,
  resolved_by uuid references users (id),
  resolved_at timestamptz,
  resolution_ciphertext text,
  holding_message_id uuid references messages (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('care_assessments');
select af_tenant_rls('care_assessments');
create index care_assessments_plan_idx on care_assessments (plan_id, created_at desc) where deleted_at is null;
create index care_assessments_open_idx on care_assessments (clinic_id, status, created_at desc, id desc) where deleted_at is null;
create index care_assessments_escalation_idx on care_assessments (next_escalation_at) where status = 'open' and deleted_at is null;
create unique index care_assessments_message on care_assessments (message_id) where message_id is not null and deleted_at is null;

-- Every foreign key has an index (deletes and joins on the referenced rows stay fast).
create index care_assessments_acknowledged_by_fk on care_assessments (acknowledged_by);
create index care_assessments_assigned_user_id_fk on care_assessments (assigned_user_id);
create index care_assessments_checkin_id_fk on care_assessments (checkin_id);
create index care_assessments_holding_message_id_fk on care_assessments (holding_message_id);
create index care_assessments_organization_id_fk on care_assessments (organization_id);
create index care_assessments_patient_id_fk on care_assessments (patient_id);
create index care_assessments_resolved_by_fk on care_assessments (resolved_by);
create index care_checkins_message_id_fk on care_checkins (message_id);
create index care_checkins_organization_id_fk on care_checkins (organization_id);
create index care_plans_cancelled_by_fk on care_plans (cancelled_by);
create index care_plans_conversation_id_fk on care_plans (conversation_id);
create index care_plans_protocol_id_fk on care_plans (protocol_id);
create index care_plans_session_id_fk on care_plans (session_id);

-- Signing a record starts its follow-up plan (same transaction as the signature); the worker
-- then checks the consent and schedules the check-ins.
create or replace function af_care_on_record_signed() returns trigger
language plpgsql as $$
begin
  if new.status = 'signed' and old.status is distinct from 'signed' then
    update care_plans set status = 'starting', activated_at = coalesce(new.signed_at, now())
    where record_id = new.id and status = 'pending_signature' and deleted_at is null;
  end if;
  return new;
end
$$;
create trigger af_care_record_signed after update of status on clinical_records for each row execute function af_care_on_record_signed();
