-- 0270 · Build 2 Voice Clinic: dictations (a professional dictates a session record) and their audio
-- segments. Audio is uploaded as a transient `voice_audio` file, transcribed by the speech service and then
-- deleted permanently; what remains is the encrypted transcript and the deletion evidence (hash, size,
-- duration, time). Transcripts are clinical content: encrypted per field (AAD table.column:id).

create table voice_dictations (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  -- the professional who dictates; dictations are private to them
  user_id uuid not null references users (id),
  patient_id uuid references patients (id),
  session_id uuid references treatment_sessions (id),
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  -- the working transcript (segments joined, or as the professional edited it)
  transcript_ciphertext text,
  transcript_edited boolean not null default false,
  audio_seconds numeric(10, 2) not null default 0 check (audio_seconds >= 0),
  segment_count int not null default 0 check (segment_count >= 0),
  -- the last structured draft (ClinicalRecordDraft JSON, encrypted) and the record confirmed from it
  draft_ciphertext text,
  structured_at timestamptz,
  record_id uuid references clinical_records (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('voice_dictations');
select af_tenant_rls('voice_dictations');
create index voice_dictations_user_idx on voice_dictations (user_id, created_at desc, id desc) where deleted_at is null;
create index voice_dictations_session_idx on voice_dictations (session_id, created_at desc) where session_id is not null;
create index voice_dictations_patient_idx on voice_dictations (patient_id) where patient_id is not null;
create index voice_dictations_org_idx on voice_dictations (organization_id, created_at desc);
create index voice_dictations_clinic_idx on voice_dictations (clinic_id, created_at desc);
create index voice_dictations_record_idx on voice_dictations (record_id) where record_id is not null;

create table voice_dictation_segments (
  id uuid primary key default af_uuidv7(),
  dictation_id uuid not null references voice_dictations (id),
  organization_id uuid not null references organizations (id),
  position int not null check (position >= 0),
  object_id uuid not null references stored_objects (id),
  status text not null default 'queued' check (status in ('queued', 'transcribing', 'transcribed', 'failed')),
  failure_code text,
  attempts int not null default 0,
  -- {text, language, languageProbability, segments:[{start,end,text}], model} (encrypted)
  transcript_ciphertext text,
  language text,
  duration_seconds numeric(10, 2) check (duration_seconds >= 0),
  speech_seconds numeric(10, 2) check (speech_seconds >= 0),
  model text,
  processing_ms int,
  transcribed_at timestamptz,
  -- spend ledger idempotency key of the metered transcription
  metered_key text,
  -- deletion evidence of the audio (the bytes are gone; this proves what was deleted and when)
  audio_sha256 char(64) check (audio_sha256 ~ '^[0-9a-f]{64}$'),
  audio_byte_size bigint check (audio_byte_size >= 0),
  audio_content_type text,
  audio_deleted_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('voice_dictation_segments');
select af_tenant_rls('voice_dictation_segments');
create unique index voice_dictation_segments_position on voice_dictation_segments (dictation_id, position) where deleted_at is null;
create unique index voice_dictation_segments_object on voice_dictation_segments (object_id);
create index voice_dictation_segments_pending_idx on voice_dictation_segments (status, created_at) where status in ('queued', 'transcribing');
create index voice_dictation_segments_org_idx on voice_dictation_segments (organization_id, created_at desc);
