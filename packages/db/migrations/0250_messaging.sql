-- 0250 · Build 2 messaging: WhatsApp Cloud API channels (the platform's shared number or the
-- clinic's own number via Embedded Signup), message templates, contacts (also people who are not
-- patients yet), conversations and messages of the Secretary AI inbox, AI suggestions, quick
-- replies, per-clinic settings (automations a human configured, SLA, escalation) and the inbox
-- of verified provider webhooks.
-- Phone numbers, names, message bodies and AI drafts are encrypted per field (AES-256-GCM, AAD
-- table.column:id); phones are matched through blind indexes.

-- ── Channels ─────────────────────────────────────────────────────────────────────────
create table whatsapp_accounts (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  -- platform: the platform's shared number, billed per message · own: the clinic's number, paid to Meta directly
  mode text not null check (mode in ('platform', 'own')),
  status text not null default 'pending' check (status in ('pending', 'connected', 'disconnected', 'error')),
  -- platform mode: the code a first message carries ("AURORA-3F7K") so it reaches this clinic
  routing_code text check (routing_code is null or routing_code ~ '^[A-Z0-9-]{4,24}$'),
  waba_id text,
  business_id text,
  phone_number_id text,
  display_phone_number text,
  verified_name text,
  quality_rating text,
  messaging_limit text,
  access_token_ciphertext text,
  token_expires_at timestamptz,
  registration_pin_ciphertext text,
  -- Embedded Signup found several numbers: the person picks one ([{id, display, name}])
  candidate_numbers jsonb not null default '[]'::jsonb,
  registered_at timestamptz,
  subscribed_at timestamptz,
  connected_by uuid references users (id),
  connected_at timestamptz,
  disconnected_at timestamptz,
  last_error text,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('whatsapp_accounts');
select af_tenant_rls('whatsapp_accounts');
create unique index whatsapp_accounts_clinic on whatsapp_accounts (clinic_id) where deleted_at is null;
create unique index whatsapp_accounts_phone on whatsapp_accounts (phone_number_id) where phone_number_id is not null and mode = 'own' and status <> 'disconnected' and deleted_at is null;
create unique index whatsapp_accounts_routing on whatsapp_accounts (routing_code) where routing_code is not null and deleted_at is null;
create index whatsapp_accounts_org_idx on whatsapp_accounts (organization_id);

-- Message templates. organization_id/whatsapp_account_id null = the platform number's templates
-- (managed by the Founder, readable by every clinic that uses the platform number).
create table whatsapp_templates (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  whatsapp_account_id uuid references whatsapp_accounts (id),
  -- the application's stable key (care_checkin, appointment_reminder…) the modules send by
  key text not null check (key ~ '^[a-z][a-z0-9_]*$'),
  name text not null check (name ~ '^[a-z0-9_]+$' and length(name) <= 512),
  language text not null check (language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  category text not null check (category in ('marketing', 'utility', 'authentication')),
  body_text text not null check (length(body_text) between 1 and 1024),
  header_text text,
  footer_text text,
  buttons jsonb not null default '[]'::jsonb,
  param_count int not null default 0 check (param_count between 0 and 20),
  status text not null default 'draft' check (status in ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')),
  meta_template_id text,
  rejection_reason text,
  quality text,
  submitted_at timestamptz,
  approved_at timestamptz,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint whatsapp_templates_owner check ((organization_id is null) = (whatsapp_account_id is null))
);
select af_standard_table('whatsapp_templates');
alter table whatsapp_templates enable row level security;
-- Platform templates are readable by every tenant; only the platform writes them.
create policy tenant_isolation on whatsapp_templates using (organization_id is null or af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));
create unique index whatsapp_templates_name on whatsapp_templates (whatsapp_account_id, name, language) nulls not distinct where deleted_at is null;
create index whatsapp_templates_key_idx on whatsapp_templates (whatsapp_account_id, key, language) where deleted_at is null;
create index whatsapp_templates_meta_idx on whatsapp_templates (meta_template_id) where meta_template_id is not null;
create index whatsapp_templates_org_idx on whatsapp_templates (organization_id);

-- ── Settings a human configured, per clinic ─────────────────────────────────────────
create table messaging_settings (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  -- manual: the inbox team is notified and picks it up · round_robin · default_user
  assignment_mode text not null default 'manual' check (assignment_mode in ('manual', 'round_robin', 'default_user')),
  default_assignee_id uuid references users (id),
  sla_first_response_minutes int not null default 15 check (sla_first_response_minutes between 1 and 1440),
  sla_escalation_minutes int not null default 30 check (sla_escalation_minutes between 1 and 1440),
  -- named humans who receive escalations (the clinic manager first)
  escalation_user_ids uuid[] not null default '{}',
  -- {"mon": [["08:00","18:00"]], …} in the clinic's time zone
  opening_hours jsonb not null default '{}'::jsonb,
  -- AI drafts a suggested reply for every inbound message (metered; off until a human turns it on)
  auto_draft boolean not null default false,
  outside_hours_ack_enabled boolean not null default false,
  outside_hours_ack_text text,
  -- [{id, question, answer, keywords[], autoAnswer}]: answers written by a human
  faqs jsonb not null default '[]'::jsonb,
  emergency_phone text,
  address_text text,
  email_fallback boolean not null default true,
  portal_fallback boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('messaging_settings');
select af_tenant_rls('messaging_settings');
create unique index messaging_settings_clinic on messaging_settings (clinic_id) where deleted_at is null;
create index messaging_settings_org_idx on messaging_settings (organization_id);

create table quick_replies (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  title text not null check (length(title) between 1 and 60),
  body text not null check (length(body) between 1 and 4000),
  icon text,
  position int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('quick_replies');
select af_tenant_rls('quick_replies');
create index quick_replies_clinic_idx on quick_replies (organization_id, clinic_id, position) where deleted_at is null;

-- ── Contacts, conversations, messages ───────────────────────────────────────────────
-- Everyone the clinic talks to, patients or not yet (unknown numbers).
create table messaging_contacts (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  patient_id uuid references patients (id),
  phone_ciphertext text,
  phone_bidx bytea,
  phone_hint text,
  profile_name_ciphertext text,
  opted_out_at timestamptz,
  opt_out_source text,
  last_inbound_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint messaging_contacts_identity check (phone_bidx is not null or patient_id is not null)
);
select af_standard_table('messaging_contacts');
select af_tenant_rls('messaging_contacts');
create unique index messaging_contacts_phone on messaging_contacts (organization_id, phone_bidx) where phone_bidx is not null and deleted_at is null;
create unique index messaging_contacts_patient_portal on messaging_contacts (organization_id, patient_id) where phone_bidx is null and deleted_at is null;
-- the shared platform number routes by phone across organizations (system scope only)
create index messaging_contacts_bidx_idx on messaging_contacts (phone_bidx) where phone_bidx is not null and deleted_at is null;
create index messaging_contacts_patient_idx on messaging_contacts (patient_id) where patient_id is not null and deleted_at is null;

create table conversations (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  contact_id uuid not null references messaging_contacts (id),
  patient_id uuid references patients (id),
  -- whatsapp_own · whatsapp_platform · portal (patient portal inbox, e-mail copies)
  channel text not null check (channel in ('whatsapp_own', 'whatsapp_platform', 'portal')),
  status text not null default 'open' check (status in ('open', 'closed')),
  assigned_to uuid references users (id),
  assigned_at timestamptz,
  assigned_by uuid,
  -- the first contact from a new number is always for a human
  first_contact boolean not null default false,
  last_message_at timestamptz,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  last_direction text check (last_direction in ('inbound', 'outbound', 'internal')),
  last_preview_ciphertext text,
  unread_count int not null default 0,
  -- the oldest inbound message nobody answered yet (law 10), with its SLA timer
  awaiting_since timestamptz,
  sla_due_at timestamptz,
  escalation_level smallint not null default 0 check (escalation_level between 0 and 3),
  last_escalated_at timestamptz,
  -- the last inbound was answered by an automation a human configured
  ai_handled boolean not null default false,
  suggestion_ready boolean not null default false,
  care_plan_id uuid,
  alert boolean not null default false,
  closed_at timestamptz,
  closed_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('conversations');
select af_tenant_rls('conversations');
create unique index conversations_clinic_contact on conversations (clinic_id, contact_id) where deleted_at is null;
create index conversations_inbox_idx on conversations (clinic_id, last_message_at desc, id desc) where deleted_at is null;
create index conversations_assignee_idx on conversations (clinic_id, assigned_to, last_message_at desc, id desc) where deleted_at is null;
create index conversations_awaiting_idx on conversations (clinic_id, awaiting_since) where awaiting_since is not null and deleted_at is null;
create index conversations_sla_idx on conversations (sla_due_at) where awaiting_since is not null and deleted_at is null;
create index conversations_patient_idx on conversations (patient_id) where patient_id is not null;
create index conversations_org_idx on conversations (organization_id, last_message_at desc);
create index conversations_care_idx on conversations (care_plan_id) where care_plan_id is not null;

create table messages (
  id uuid primary key default af_uuidv7(),
  conversation_id uuid not null references conversations (id),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  direction text not null check (direction in ('inbound', 'outbound', 'internal')),
  kind text not null check (kind in ('text', 'media', 'template', 'interactive', 'reaction', 'location', 'note', 'system', 'unsupported')),
  -- contact · user · auto_rule (an automation a human configured) · care_ai · system
  author_type text not null check (author_type in ('contact', 'user', 'auto_rule', 'care_ai', 'system')),
  author_user_id uuid references users (id),
  channel text not null check (channel in ('whatsapp', 'email', 'portal', 'internal')),
  body_ciphertext text,
  system_code text,
  system_params jsonb not null default '{}'::jsonb,
  media_object_id uuid references stored_objects (id),
  media_kind text check (media_kind in ('image', 'video', 'audio', 'document', 'sticker')),
  media_status text check (media_status in ('pending', 'available', 'rejected', 'failed')),
  provider_media_id text,
  template_id uuid references whatsapp_templates (id),
  template_params_ciphertext text,
  provider_message_id text,
  reply_to_message_id uuid,
  purpose text,
  source_type text,
  source_id uuid,
  status text not null check (status in ('received', 'queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'cancelled')),
  error_code text,
  error_detail text,
  attempts int not null default 0,
  -- spend ledger meter (platform number only; own numbers are paid to Meta directly)
  meter_key text,
  metered_at timestamptz,
  auto_rule text,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('messages');
select af_tenant_rls('messages');
create index messages_conversation_idx on messages (conversation_id, created_at desc, id desc) where deleted_at is null;
create unique index messages_provider_id on messages (provider_message_id) where provider_message_id is not null;
create index messages_pending_idx on messages (status, created_at) where status in ('queued', 'sending');
create index messages_source_idx on messages (source_type, source_id) where source_id is not null;
create index messages_org_idx on messages (organization_id, created_at desc);
create index messages_media_idx on messages (media_object_id) where media_object_id is not null;

-- Messages to the shared platform number that no clinic could be identified for: a platform
-- person routes them (nobody is left unanswered).
create table whatsapp_unrouted_messages (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  phone_ciphertext text not null,
  phone_bidx bytea not null,
  phone_hint text,
  profile_name_ciphertext text,
  payload_ciphertext text not null,
  provider_message_id text not null,
  received_at timestamptz not null,
  routed_clinic_id uuid references clinics (id),
  routed_by uuid references users (id),
  routed_at timestamptz,
  routed_message_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('whatsapp_unrouted_messages');
select af_tenant_rls('whatsapp_unrouted_messages');
create unique index whatsapp_unrouted_provider on whatsapp_unrouted_messages (provider_message_id);
create index whatsapp_unrouted_open_idx on whatsapp_unrouted_messages (received_at desc, id desc) where routed_at is null and deleted_at is null;

-- AI suggestions of the Secretary AI: a drafted reply and proposed actions; nothing is sent or
-- run until a permitted human confirms.
create table messaging_suggestions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  conversation_id uuid not null references conversations (id),
  for_message_id uuid references messages (id),
  status text not null default 'ready' check (status in ('ready', 'sent', 'dismissed', 'superseded')),
  draft_ciphertext text,
  -- [{id, actionId, input, rationale, status, decidedBy, decidedAt, errorCode}]
  proposals_ciphertext text,
  intent text,
  requested_by uuid references users (id),
  model text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_cents bigint not null default 0,
  currency char(3) not null default 'BRL',
  decided_by uuid references users (id),
  decided_at timestamptz,
  sent_message_id uuid references messages (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('messaging_suggestions');
select af_tenant_rls('messaging_suggestions');
create index messaging_suggestions_conversation_idx on messaging_suggestions (conversation_id, created_at desc) where deleted_at is null;
create unique index messaging_suggestions_message on messaging_suggestions (for_message_id) where for_message_id is not null and status = 'ready' and deleted_at is null;

-- ── Provider webhooks (verified, stored encrypted, processed idempotently by the worker) ──
create table whatsapp_webhook_events (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  body_sha256 char(64) not null,
  payload_ciphertext text not null,
  status text not null default 'pending' check (status in ('pending', 'processed', 'failed')),
  attempts int not null default 0,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('whatsapp_webhook_events');
select af_tenant_rls('whatsapp_webhook_events');
create unique index whatsapp_webhook_events_body on whatsapp_webhook_events (body_sha256);
create index whatsapp_webhook_events_pending_idx on whatsapp_webhook_events (received_at) where status <> 'processed';

-- Every foreign key has an index (deletes and joins on the referenced rows stay fast).
create index conversations_assigned_to_fk on conversations (assigned_to);
create index conversations_contact_id_fk on conversations (contact_id);
create index messages_author_user_id_fk on messages (author_user_id);
create index messages_clinic_id_fk on messages (clinic_id);
create index messages_template_id_fk on messages (template_id);
create index messaging_contacts_clinic_id_fk on messaging_contacts (clinic_id);
create index messaging_settings_default_assignee_id_fk on messaging_settings (default_assignee_id);
create index messaging_suggestions_clinic_id_fk on messaging_suggestions (clinic_id);
create index messaging_suggestions_decided_by_fk on messaging_suggestions (decided_by);
create index messaging_suggestions_organization_id_fk on messaging_suggestions (organization_id);
create index messaging_suggestions_requested_by_fk on messaging_suggestions (requested_by);
create index messaging_suggestions_sent_message_id_fk on messaging_suggestions (sent_message_id);
create index quick_replies_clinic_id_fk on quick_replies (clinic_id);
create index whatsapp_accounts_connected_by_fk on whatsapp_accounts (connected_by);
create index whatsapp_unrouted_messages_organization_id_fk on whatsapp_unrouted_messages (organization_id);
create index whatsapp_unrouted_messages_routed_by_fk on whatsapp_unrouted_messages (routed_by);
create index whatsapp_unrouted_messages_routed_clinic_id_fk on whatsapp_unrouted_messages (routed_clinic_id);
create index whatsapp_webhook_events_organization_id_fk on whatsapp_webhook_events (organization_id);
