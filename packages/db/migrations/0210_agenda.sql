-- 0210 · Build 2 agenda: rooms, professionals who attend (working hours and availability
-- exceptions per unit), recurring series, the booking side of an appointment, the waitlist,
-- reminder rules a person configures per unit and confirmation requests sent to patients.
--
-- The treatment session (0201, `treatment_sessions`) IS the appointment record: patient,
-- professional, procedure, start/end and status live there. `agenda_bookings` holds what the
-- agenda adds to it (room, series, confirmation, check-in, cancellation and no-show details),
-- one row per session. Its time range and blocking flag are mirrored from the session by a
-- trigger, so room conflicts are an index range scan.

-- ── Rooms ─────────────────────────────────────────────────────────────────────────────
create table agenda_rooms (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  name text not null check (length(name) between 1 and 80),
  color text check (color ~ '^#[0-9A-Fa-f]{6}$'),
  sort_order int not null default 0 check (sort_order between 0 and 10000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('agenda_rooms');
select af_tenant_rls('agenda_rooms');
create unique index agenda_rooms_clinic_name on agenda_rooms (clinic_id, lower(name)) where deleted_at is null;
create index agenda_rooms_org_idx on agenda_rooms (organization_id);

-- ── Professionals who attend in a unit ─────────────────────────────────────────────────
create table agenda_professionals (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  user_id uuid not null references users (id),
  color text check (color ~ '^#[0-9A-Fa-f]{6}$'),
  default_room_id uuid references agenda_rooms (id),
  -- granularity of the booking grid for this professional
  slot_minutes int not null default 15 check (slot_minutes in (5, 10, 15, 20, 30, 60)),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('agenda_professionals');
select af_tenant_rls('agenda_professionals');
create unique index agenda_professionals_clinic_user on agenda_professionals (clinic_id, user_id) where deleted_at is null;
create index agenda_professionals_user_idx on agenda_professionals (user_id);
create index agenda_professionals_org_idx on agenda_professionals (organization_id);
create index agenda_professionals_room_idx on agenda_professionals (default_room_id) where default_room_id is not null;

-- Weekly working hours, in the unit's local time (0 = Sunday … 6 = Saturday).
create table agenda_working_hours (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  professional_id uuid not null references agenda_professionals (id),
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  room_id uuid references agenda_rooms (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint agenda_working_hours_range check (end_time > start_time)
);
select af_standard_table('agenda_working_hours');
select af_tenant_rls('agenda_working_hours');
create index agenda_working_hours_pro_idx on agenda_working_hours (professional_id, weekday) where deleted_at is null;
create index agenda_working_hours_org_idx on agenda_working_hours (organization_id);
create index agenda_working_hours_clinic_idx on agenda_working_hours (clinic_id);
create index agenda_working_hours_room_idx on agenda_working_hours (room_id) where room_id is not null;

-- Exceptions: time off ('unavailable') or extra hours outside the weekly schedule ('available').
create table agenda_availability_exceptions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  professional_id uuid not null references agenda_professionals (id),
  kind text not null check (kind in ('unavailable', 'available')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text check (length(reason) <= 200),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint agenda_availability_exceptions_range check (ends_at > starts_at)
);
select af_standard_table('agenda_availability_exceptions');
select af_tenant_rls('agenda_availability_exceptions');
create index agenda_exceptions_pro_idx on agenda_availability_exceptions (professional_id, starts_at) where deleted_at is null;
create index agenda_exceptions_org_idx on agenda_availability_exceptions (organization_id);
create index agenda_exceptions_clinic_idx on agenda_availability_exceptions (clinic_id);

-- ── Recurring series ───────────────────────────────────────────────────────────────────
-- Occurrences are sessions (one booking each) generated from the rule in the unit's time zone:
-- "every Tuesday at 09:00" stays 09:00 local across daylight-saving changes.
create table agenda_series (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  professional_id uuid not null references users (id),
  room_id uuid references agenda_rooms (id),
  procedure_id uuid references procedures (id),
  frequency text not null check (frequency in ('daily', 'weekly', 'monthly')),
  interval_count smallint not null default 1 check (interval_count between 1 and 52),
  weekdays smallint[] not null default '{}',
  local_time time not null,
  duration_minutes int not null check (duration_minutes between 5 and 720),
  buffer_minutes int not null default 0 check (buffer_minutes between 0 and 240),
  time_zone text not null,
  starts_on date not null,
  until_on date,
  occurrence_count int check (occurrence_count between 1 and 200),
  -- a later series that continues this one after an "edit this and following" split
  split_from_id uuid references agenda_series (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint agenda_series_end check (until_on is not null or occurrence_count is not null),
  constraint agenda_series_until check (until_on is null or until_on >= starts_on),
  constraint agenda_series_weekdays check (weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[])
);
select af_standard_table('agenda_series');
select af_tenant_rls('agenda_series');
create index agenda_series_clinic_idx on agenda_series (clinic_id, starts_on) where deleted_at is null;
create index agenda_series_org_idx on agenda_series (organization_id);
create index agenda_series_patient_idx on agenda_series (patient_id);
create index agenda_series_professional_idx on agenda_series (professional_id);
create index agenda_series_room_idx on agenda_series (room_id) where room_id is not null;
create index agenda_series_procedure_idx on agenda_series (procedure_id) where procedure_id is not null;
create index agenda_series_split_idx on agenda_series (split_from_id) where split_from_id is not null;

-- ── Waitlist ───────────────────────────────────────────────────────────────────────────
create table agenda_waitlist_entries (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  patient_id uuid not null references patients (id),
  procedure_id uuid references procedures (id),
  -- preferred professional (null = anyone)
  professional_id uuid references users (id),
  duration_minutes int not null check (duration_minutes between 5 and 720),
  -- preferred weekdays (empty = any day) and local time window (null = any time)
  weekdays smallint[] not null default '{}',
  window_start time,
  window_end time,
  earliest_on date,
  latest_on date,
  priority smallint not null default 0 check (priority between 0 and 2),
  notes_ciphertext text,
  status text not null default 'waiting' check (status in ('waiting', 'booked')),
  booked_session_id uuid references treatment_sessions (id),
  booked_at timestamptz,
  booked_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint agenda_waitlist_window check ((window_start is null) = (window_end is null) and (window_end is null or window_end > window_start)),
  constraint agenda_waitlist_dates check (earliest_on is null or latest_on is null or latest_on >= earliest_on),
  constraint agenda_waitlist_weekdays check (weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  constraint agenda_waitlist_booked check ((status = 'booked') = (booked_session_id is not null))
);
select af_standard_table('agenda_waitlist_entries');
select af_tenant_rls('agenda_waitlist_entries');
create index agenda_waitlist_clinic_idx on agenda_waitlist_entries (clinic_id, status, priority desc, created_at, id) where deleted_at is null;
create index agenda_waitlist_org_idx on agenda_waitlist_entries (organization_id);
create index agenda_waitlist_patient_idx on agenda_waitlist_entries (patient_id);
create index agenda_waitlist_procedure_idx on agenda_waitlist_entries (procedure_id) where procedure_id is not null;
create index agenda_waitlist_professional_idx on agenda_waitlist_entries (professional_id) where professional_id is not null;
create index agenda_waitlist_session_idx on agenda_waitlist_entries (booked_session_id) where booked_session_id is not null;
create index agenda_waitlist_booked_by_idx on agenda_waitlist_entries (booked_by) where booked_by is not null;

-- ── Bookings (the agenda side of a session) ────────────────────────────────────────────
create table agenda_bookings (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  session_id uuid not null references treatment_sessions (id),
  room_id uuid references agenda_rooms (id),
  series_id uuid references agenda_series (id),
  -- the occurrence's local date in its series (stable across "this occurrence" moves)
  occurrence_on date,
  buffer_minutes int not null default 0 check (buffer_minutes between 0 and 240),
  source text not null default 'agenda' check (source in ('agenda', 'series', 'waitlist', 'portal')),
  waitlist_entry_id uuid references agenda_waitlist_entries (id),
  notes_ciphertext text,
  confirmation_status text not null default 'unconfirmed' check (confirmation_status in ('unconfirmed', 'requested', 'confirmed', 'declined')),
  confirmation_at timestamptz,
  confirmation_via text check (confirmation_via in ('link', 'portal', 'reply', 'phone', 'in_person')),
  checked_in_at timestamptz,
  checked_in_by uuid references users (id),
  cancelled_at timestamptz,
  cancelled_by uuid references users (id),
  cancellation_reason text check (length(cancellation_reason) <= 300),
  cancelled_by_patient boolean not null default false,
  no_show_at timestamptz,
  no_show_by uuid references users (id),
  -- mirrored from treatment_sessions (trigger below): the blocked range and whether it blocks
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  blocking boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint agenda_bookings_range check (ends_at > starts_at)
);
select af_standard_table('agenda_bookings');
select af_tenant_rls('agenda_bookings');
create unique index agenda_bookings_session on agenda_bookings (session_id);
create index agenda_bookings_room_idx on agenda_bookings (room_id, starts_at) where blocking and deleted_at is null;
create index agenda_bookings_series_idx on agenda_bookings (series_id, occurrence_on) where series_id is not null;
create index agenda_bookings_clinic_idx on agenda_bookings (clinic_id, starts_at);
create index agenda_bookings_cancelled_idx on agenda_bookings (clinic_id, cancelled_at desc) where cancelled_at is not null;
create index agenda_bookings_org_idx on agenda_bookings (organization_id);
create index agenda_bookings_waitlist_idx on agenda_bookings (waitlist_entry_id) where waitlist_entry_id is not null;
create index agenda_bookings_checked_in_by_idx on agenda_bookings (checked_in_by) where checked_in_by is not null;
create index agenda_bookings_cancelled_by_idx on agenda_bookings (cancelled_by) where cancelled_by is not null;
create index agenda_bookings_no_show_by_idx on agenda_bookings (no_show_by) where no_show_by is not null;

-- Keeps the booking's range and blocking flag in step with its session, whoever changes it
-- (the agenda, the clinical flow or the iPhone app).
create or replace function af_agenda_sync_booking() returns trigger
language plpgsql as $$
begin
  update agenda_bookings b
     set starts_at = new.starts_at,
         ends_at = coalesce(new.ends_at, new.starts_at + interval '30 minutes') + make_interval(mins => b.buffer_minutes),
         blocking = new.status in ('scheduled', 'in_progress') and new.deleted_at is null
   where b.session_id = new.id
     and (b.starts_at is distinct from new.starts_at
       or b.ends_at is distinct from coalesce(new.ends_at, new.starts_at + interval '30 minutes') + make_interval(mins => b.buffer_minutes)
       or b.blocking is distinct from (new.status in ('scheduled', 'in_progress') and new.deleted_at is null));
  return null;
end
$$;
create trigger af_agenda_sync_booking after update of starts_at, ends_at, status, deleted_at on treatment_sessions
  for each row execute function af_agenda_sync_booking();

-- Professional and patient overlap checks read the session table directly.
create index treatment_sessions_pro_blocking_idx on treatment_sessions (professional_id, starts_at)
  where deleted_at is null and status in ('scheduled', 'in_progress');
create index treatment_sessions_patient_blocking_idx on treatment_sessions (patient_id, starts_at)
  where deleted_at is null and status in ('scheduled', 'in_progress');

-- ── Reminder rules (configured by a person, per unit) ──────────────────────────────────
-- Nothing is sent by itself (law 15): a rule exists only because a permitted person created it.
create table agenda_reminder_rules (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  kind text not null check (kind in ('confirmation', 'reminder')),
  minutes_before int not null check (minutes_before between 30 and 20160),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('agenda_reminder_rules');
select af_tenant_rls('agenda_reminder_rules');
create unique index agenda_reminder_rules_unique on agenda_reminder_rules (clinic_id, kind, minutes_before) where deleted_at is null;
create index agenda_reminder_rules_org_idx on agenda_reminder_rules (organization_id);
-- The dispatcher scans active rules of every unit.
create index agenda_reminder_rules_active_idx on agenda_reminder_rules (minutes_before) where active and deleted_at is null;

-- ── Confirmation requests and reminders sent to patients ───────────────────────────────
create table agenda_confirmation_requests (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  session_id uuid not null references treatment_sessions (id),
  patient_id uuid not null references patients (id),
  kind text not null check (kind in ('confirmation', 'reminder')),
  -- null when a person sent it; the rule otherwise
  rule_id uuid references agenda_reminder_rules (id),
  requested_by uuid references users (id),
  -- SHA-256 of the patient's one-time link token (confirmations only)
  token_hash bytea,
  channel text check (channel in ('whatsapp', 'email', 'portal')),
  message_id text,
  sent_at timestamptz not null default now(),
  expires_at timestamptz,
  responded_at timestamptz,
  response text check (response in ('confirmed', 'declined')),
  response_via text check (response_via in ('link', 'portal', 'reply')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint agenda_confirmation_token check ((kind = 'confirmation') = (token_hash is not null)),
  constraint agenda_confirmation_response check ((response is null) = (responded_at is null))
);
select af_standard_table('agenda_confirmation_requests');
select af_tenant_rls('agenda_confirmation_requests');
create unique index agenda_confirmation_token_idx on agenda_confirmation_requests (token_hash) where token_hash is not null;
create unique index agenda_confirmation_rule_once on agenda_confirmation_requests (session_id, rule_id) where rule_id is not null and deleted_at is null;
create index agenda_confirmation_session_idx on agenda_confirmation_requests (session_id, sent_at desc);
create index agenda_confirmation_patient_idx on agenda_confirmation_requests (patient_id);
create index agenda_confirmation_org_idx on agenda_confirmation_requests (organization_id);
create index agenda_confirmation_clinic_idx on agenda_confirmation_requests (clinic_id);
create index agenda_confirmation_rule_idx on agenda_confirmation_requests (rule_id) where rule_id is not null;
create index agenda_confirmation_requested_by_idx on agenda_confirmation_requests (requested_by) where requested_by is not null;

grant select, insert, update on agenda_rooms, agenda_professionals, agenda_working_hours, agenda_availability_exceptions,
  agenda_series, agenda_waitlist_entries, agenda_bookings, agenda_reminder_rules, agenda_confirmation_requests to af_app;
