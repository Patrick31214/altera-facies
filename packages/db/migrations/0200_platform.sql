-- 0200 · Build 2 platform layer: object storage and resumable uploads, notifications
-- (in-app inbox, Web Push, e-mail) with categories, preferences and quiet hours, and the
-- AI engine's conversations. Every table follows the standard columns, soft delete and RLS.

-- ── Object storage ─────────────────────────────────────────────────────────────────
-- A stored file. Bytes live in S3-compatible object storage (private bucket, server-side
-- encryption); clinical files are additionally envelope-encrypted (AES-256-GCM, one data key
-- per object, wrapped by the field-encryption keys). A file is only ever served once the
-- malware scan passed (status 'available').
create table stored_objects (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  clinic_id uuid references clinics (id),
  kind text not null check (kind ~ '^[a-z][a-z0-9_]*$'),
  -- clinical (patient-related) files are envelope-encrypted; others rely on SSE only.
  clinical boolean not null default false,
  status text not null default 'processing'
    check (status in ('processing', 'available', 'quarantined', 'rejected')),
  rejection_reason text,
  object_key text not null,
  declared_content_type text not null,
  content_type text,
  byte_size bigint not null check (byte_size >= 0),
  sha256 char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- envelope encryption: the data key encrypted with FieldEncryption (AAD stored_objects.dek:<id>)
  dek_ciphertext text,
  iv bytea,
  auth_tag bytea,
  stored_byte_size bigint,
  scan_engine text,
  scan_result text,
  scanned_at timestamptz,
  width int,
  height int,
  duration_ms int,
  metadata_stripped boolean not null default false,
  derivatives jsonb not null default '[]'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  -- the record this file belongs to (patient, session, incident, document…)
  owner_type text,
  owner_id uuid,
  patient_id uuid,
  upload_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint stored_objects_envelope check (not clinical or status <> 'available' or (dek_ciphertext is not null and iv is not null and auth_tag is not null))
);
select af_standard_table('stored_objects');
select af_tenant_rls('stored_objects');
create unique index stored_objects_key on stored_objects (object_key);
create index stored_objects_org_idx on stored_objects (organization_id, created_at desc, id desc);
create index stored_objects_clinic_idx on stored_objects (clinic_id) where clinic_id is not null;
create index stored_objects_owner_idx on stored_objects (owner_type, owner_id, created_at desc) where owner_id is not null;
create index stored_objects_patient_idx on stored_objects (patient_id, kind, created_at desc, id desc) where patient_id is not null;
create index stored_objects_status_idx on stored_objects (status, created_at) where status = 'processing';
create index stored_objects_upload_idx on stored_objects (upload_id) where upload_id is not null;
create index stored_objects_created_by_idx on stored_objects (created_by) where created_by is not null;

-- A resumable upload (the protocol of the iPhone/iPad UploadService): created with the
-- whole-file SHA-256, parts PUT with their own SHA-256, then completed.
create table uploads (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  user_id uuid not null references users (id),
  kind text not null check (kind ~ '^[a-z][a-z0-9_]*$'),
  patient_id uuid,
  session_id uuid,
  declared_content_type text not null,
  byte_size bigint not null check (byte_size > 0),
  sha256 char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),
  part_size bigint not null check (part_size > 0),
  part_count int not null check (part_count between 1 and 10000),
  metadata jsonb not null default '{}'::jsonb,
  state text not null default 'open' check (state in ('open', 'completing', 'completed', 'expired', 'failed')),
  failure_code text,
  staging_prefix text not null,
  object_id uuid references stored_objects (id),
  expires_at timestamptz not null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('uploads');
select af_tenant_rls('uploads');
create index uploads_org_idx on uploads (organization_id, created_at desc, id desc);
create index uploads_user_idx on uploads (user_id, created_at desc);
create index uploads_expiry_idx on uploads (expires_at) where state in ('open', 'completing');
create index uploads_clinic_idx on uploads (clinic_id) where clinic_id is not null;
create index uploads_object_idx on uploads (object_id) where object_id is not null;

create table upload_parts (
  id uuid primary key default af_uuidv7(),
  upload_id uuid not null references uploads (id),
  organization_id uuid not null references organizations (id),
  part_number int not null check (part_number between 1 and 10000),
  byte_size bigint not null check (byte_size > 0),
  sha256 char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),
  etag text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('upload_parts');
select af_tenant_rls('upload_parts');
create unique index upload_parts_key on upload_parts (upload_id, part_number) where deleted_at is null;
create index upload_parts_org_idx on upload_parts (organization_id);

-- ── Notifications ──────────────────────────────────────────────────────────────────
-- One row per recipient: the in-app inbox. Deliveries (push, e-mail) are tracked separately.
create table notifications (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  clinic_id uuid references clinics (id),
  user_id uuid not null references users (id),
  category text not null check (category ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  title text not null check (length(title) between 1 and 200),
  body text check (length(body) <= 2000),
  -- the exact place it refers to (law 13): an app path such as /pacientes/<id>?secao=alergias
  link text not null check (link ~ '^/[^/]'),
  data jsonb not null default '{}'::jsonb,
  -- groups several notifications about the same thing (collapses push notifications)
  topic text,
  source_type text,
  source_id text,
  read_at timestamptz,
  seen_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('notifications');
alter table notifications enable row level security;
create policy tenant_isolation on notifications
  using (af_current_scope() = 'system' or user_id = af_current_user_id() or af_rls_allows(organization_id))
  with check (af_current_scope() = 'system' or af_rls_allows(organization_id) or user_id = af_current_user_id());
create index notifications_inbox_idx on notifications (user_id, created_at desc, id desc) where deleted_at is null;
create index notifications_unread_idx on notifications (user_id) where read_at is null and deleted_at is null;
create index notifications_org_idx on notifications (organization_id, created_at desc) where organization_id is not null;
create index notifications_clinic_idx on notifications (clinic_id) where clinic_id is not null;
create index notifications_source_idx on notifications (source_type, source_id) where source_id is not null;
create unique index notifications_dedupe on notifications (user_id, source_type, source_id, category)
  where source_id is not null and deleted_at is null;

-- A Web Push subscription: exactly one per device (law: "one subscription per device"),
-- listed to the person with "remover este aparelho". Keys are secrets (encrypted).
create table push_subscriptions (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  device_uuid uuid not null,
  app text not null default 'web' check (app in ('web', 'portal')),
  endpoint_ciphertext text not null,
  endpoint_hash bytea not null,
  p256dh_ciphertext text not null,
  auth_ciphertext text not null,
  label text not null check (length(label) between 1 and 120),
  user_agent text,
  platform text,
  status text not null default 'active' check (status in ('active', 'expired', 'removed')),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_count int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('push_subscriptions');
alter table push_subscriptions enable row level security;
create policy owner_only on push_subscriptions
  using (af_current_scope() = 'system' or user_id = af_current_user_id())
  with check (af_current_scope() = 'system' or user_id = af_current_user_id());
create unique index push_subscriptions_device on push_subscriptions (user_id, device_uuid, app) where deleted_at is null;
create unique index push_subscriptions_endpoint on push_subscriptions (endpoint_hash) where deleted_at is null;
create index push_subscriptions_user_idx on push_subscriptions (user_id) where deleted_at is null and status = 'active';

-- Per-category channel choices. Categories come from code (the category registry).
create table notification_preferences (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  category text not null,
  in_app boolean not null default true,
  push boolean not null default true,
  email boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('notification_preferences');
alter table notification_preferences enable row level security;
create policy owner_only on notification_preferences
  using (af_current_scope() = 'system' or user_id = af_current_user_id())
  with check (af_current_scope() = 'system' or user_id = af_current_user_id());
create unique index notification_preferences_key on notification_preferences (user_id, category) where deleted_at is null;

-- Quiet hours (in the person's time zone). Urgent notifications (clinical red flags) still go out.
create table notification_settings (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  quiet_hours_enabled boolean not null default false,
  quiet_start time not null default '22:00',
  quiet_end time not null default '07:00',
  time_zone text not null default 'America/Sao_Paulo',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('notification_settings');
alter table notification_settings enable row level security;
create policy owner_only on notification_settings
  using (af_current_scope() = 'system' or user_id = af_current_user_id())
  with check (af_current_scope() = 'system' or user_id = af_current_user_id());
create unique index notification_settings_user on notification_settings (user_id) where deleted_at is null;

-- Every delivery attempt of a notification on a channel (audit trail, retries).
create table notification_deliveries (
  id uuid primary key default af_uuidv7(),
  notification_id uuid not null references notifications (id),
  organization_id uuid references organizations (id),
  user_id uuid not null references users (id),
  channel text not null check (channel in ('in_app', 'push', 'email')),
  push_subscription_id uuid references push_subscriptions (id),
  status text not null default 'pending'
    check (status in ('pending', 'deferred', 'sent', 'failed', 'skipped')),
  skip_reason text,
  deferred_until timestamptz,
  attempts int not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('notification_deliveries');
alter table notification_deliveries enable row level security;
create policy tenant_isolation on notification_deliveries
  using (af_current_scope() = 'system' or user_id = af_current_user_id() or af_rls_allows(organization_id))
  with check (af_current_scope() = 'system');
create index notification_deliveries_notification_idx on notification_deliveries (notification_id);
create unique index notification_deliveries_key on notification_deliveries (notification_id, channel, push_subscription_id)
  nulls not distinct where deleted_at is null;
create index notification_deliveries_sub_idx on notification_deliveries (push_subscription_id) where push_subscription_id is not null;
create index notification_deliveries_user_idx on notification_deliveries (user_id, created_at desc);
create index notification_deliveries_org_idx on notification_deliveries (organization_id) where organization_id is not null;

-- ── AI engine ──────────────────────────────────────────────────────────────────────
-- A conversation with the AI (Copilot, record structuring, Secretary suggestions…). Private
-- to its owner. Message content can carry health data: it is encrypted per field.
create table ai_conversations (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  clinic_id uuid references clinics (id),
  user_id uuid not null references users (id),
  purpose text not null check (purpose ~ '^[a-z][a-z0-9_]*$'),
  title text,
  model text,
  message_count int not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cost_cents bigint not null default 0,
  currency char(3) not null default 'BRL',
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('ai_conversations');
alter table ai_conversations enable row level security;
create policy owner_only on ai_conversations
  using (af_current_scope() = 'system' or (user_id = af_current_user_id() and (organization_id is null or af_rls_allows(organization_id))))
  with check (af_current_scope() = 'system' or (user_id = af_current_user_id() and (organization_id is null or af_rls_allows(organization_id))));
create index ai_conversations_user_idx on ai_conversations (user_id, organization_id, last_message_at desc nulls last, id desc) where deleted_at is null;
create index ai_conversations_org_idx on ai_conversations (organization_id) where organization_id is not null;
create index ai_conversations_clinic_idx on ai_conversations (clinic_id) where clinic_id is not null;

create table ai_messages (
  id uuid primary key default af_uuidv7(),
  conversation_id uuid not null references ai_conversations (id),
  organization_id uuid references organizations (id),
  user_id uuid not null references users (id),
  seq int not null,
  role text not null check (role in ('user', 'assistant')),
  -- the content blocks (text, tool_use, tool_result) as JSON, encrypted (AAD ai_messages.content:<id>)
  content_ciphertext text not null,
  input_mode text check (input_mode in ('text', 'voice')),
  model text,
  stop_reason text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cache_read_tokens int not null default 0,
  cache_write_tokens int not null default 0,
  cost_cents bigint not null default 0,
  currency char(3) not null default 'BRL',
  proposal_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('ai_messages');
alter table ai_messages enable row level security;
create policy owner_only on ai_messages
  using (af_current_scope() = 'system' or (user_id = af_current_user_id() and (organization_id is null or af_rls_allows(organization_id))))
  with check (af_current_scope() = 'system' or (user_id = af_current_user_id() and (organization_id is null or af_rls_allows(organization_id))));
create unique index ai_messages_seq on ai_messages (conversation_id, seq);
create index ai_messages_org_idx on ai_messages (organization_id) where organization_id is not null;
create index ai_messages_user_idx on ai_messages (user_id);

grant select, insert, update on stored_objects, uploads, upload_parts, notifications, push_subscriptions,
  notification_preferences, notification_settings, notification_deliveries, ai_conversations, ai_messages to af_app;
