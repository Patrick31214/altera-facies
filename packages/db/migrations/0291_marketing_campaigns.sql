-- 0291 · Build 2 Marketing AI: audience segments (saved filters over patients; only patients with a
-- valid marketing consent and an opt-in for the channel are ever messaged), campaigns (WhatsApp
-- approved templates or e-mail) and their recipients.
--
-- A campaign moves draft → in_review → (a permitted person confirms the content and the cost) →
-- scheduled / sending → completed. It can be stopped at any time; the Founder's kill switch and
-- limits pause it. Recipients are frozen at confirmation; each one is sent at most once.

create table marketing_segments (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- the unit whose patients the segment covers (null = every unit of the organization)
  clinic_id uuid references clinics (id),
  name text not null check (length(name) between 2 and 120),
  description text check (length(description) <= 500),
  -- the validated filter set (see packages/core/src/domain/marketing/filters.ts)
  filters jsonb not null check (jsonb_typeof(filters) = 'object'),
  last_count int,
  last_eligible jsonb,
  last_counted_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('marketing_segments');
select af_tenant_rls('marketing_segments');
create index marketing_segments_org_idx on marketing_segments (organization_id, updated_at desc, id desc) where deleted_at is null;
create index marketing_segments_clinic_idx on marketing_segments (clinic_id) where clinic_id is not null;

create table marketing_campaigns (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  segment_id uuid not null references marketing_segments (id),
  name text not null check (length(name) between 2 and 120),
  channel text not null check (channel in ('whatsapp', 'email')),
  status text not null default 'draft'
    check (status in ('draft', 'in_review', 'scheduled', 'sending', 'paused', 'completed', 'stopped')),
  -- WhatsApp: an approved marketing template of the clinic's sender, and its parameters
  template_key text check (template_key ~ '^[a-z][a-z0-9_]{1,60}$'),
  template_params jsonb not null default '[]'::jsonb check (jsonb_typeof(template_params) = 'array'),
  -- E-mail
  email_subject text check (length(email_subject) <= 200),
  email_body text check (length(email_body) <= 5000),
  -- sha-256 of what is sent (content, channel, segment filters): the confirmation names it
  content_hash char(64) not null check (content_hash ~ '^[0-9a-f]{64}$'),
  ai_assisted boolean not null default false,
  ai_run_id uuid references marketing_ai_runs (id),
  scheduled_at timestamptz,
  submitted_at timestamptz,
  submitted_by uuid references users (id),
  returned_at timestamptz,
  returned_by uuid references users (id),
  return_reason text check (length(return_reason) <= 500),
  -- the confirmation: who, when, the estimate they saw and the amount they approved
  confirmed_at timestamptz,
  confirmed_by uuid references users (id),
  estimate jsonb,
  approved_amount_cents bigint check (approved_amount_cents >= 0),
  approved_currency char(3),
  recipients_total int not null default 0 check (recipients_total >= 0),
  started_at timestamptz,
  completed_at timestamptz,
  paused_at timestamptz,
  paused_reason text,
  stopped_at timestamptz,
  stopped_by uuid references users (id),
  stop_reason text check (length(stop_reason) <= 500),
  last_dispatch_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint marketing_campaigns_content check (
    (channel = 'whatsapp' and template_key is not null) or (channel = 'email' and email_subject is not null and email_body is not null)
    or status = 'draft'
  ),
  constraint marketing_campaigns_confirmed check (
    status in ('draft', 'in_review') or (confirmed_at is not null and confirmed_by is not null and approved_amount_cents is not null)
  )
);
select af_standard_table('marketing_campaigns');
select af_tenant_rls('marketing_campaigns');
create index marketing_campaigns_clinic_idx on marketing_campaigns (clinic_id, created_at desc, id desc) where deleted_at is null;
create index marketing_campaigns_status_idx on marketing_campaigns (clinic_id, status, created_at desc, id desc) where deleted_at is null;
create index marketing_campaigns_due_idx on marketing_campaigns (status, scheduled_at) where status in ('scheduled', 'sending') and deleted_at is null;
create index marketing_campaigns_segment_idx on marketing_campaigns (segment_id);
create index marketing_campaigns_org_idx on marketing_campaigns (organization_id);

create table marketing_campaign_recipients (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  campaign_id uuid not null references marketing_campaigns (id),
  patient_id uuid not null references patients (id),
  channel text not null check (channel in ('whatsapp', 'email')),
  status text not null default 'pending' check (status in ('pending', 'queued', 'skipped', 'failed', 'cancelled')),
  -- why it was skipped, failed or cancelled (consent_missing, opted_out, frequency_cap, no_contact, …)
  reason text,
  message_id uuid,
  conversation_id uuid,
  queued_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint marketing_recipients_queued check ((status = 'queued') = (queued_at is not null and message_id is not null))
);
select af_standard_table('marketing_campaign_recipients');
select af_tenant_rls('marketing_campaign_recipients');
create unique index marketing_recipients_once on marketing_campaign_recipients (campaign_id, patient_id);
create index marketing_recipients_campaign_idx on marketing_campaign_recipients (campaign_id, status, id);
create index marketing_recipients_patient_idx on marketing_campaign_recipients (patient_id, channel, queued_at desc) where status = 'queued';
create index marketing_recipients_message_idx on marketing_campaign_recipients (message_id) where message_id is not null;
create index marketing_recipients_org_idx on marketing_campaign_recipients (organization_id);
create index marketing_recipients_clinic_idx on marketing_campaign_recipients (clinic_id);
-- People who acted on a campaign (foreign keys stay indexed for user erasure and joins).
create index marketing_campaigns_ai_run_idx on marketing_campaigns (ai_run_id) where ai_run_id is not null;
create index marketing_campaigns_submitted_by_idx on marketing_campaigns (submitted_by) where submitted_by is not null;
create index marketing_campaigns_returned_by_idx on marketing_campaigns (returned_by) where returned_by is not null;
create index marketing_campaigns_confirmed_by_idx on marketing_campaigns (confirmed_by) where confirmed_by is not null;
create index marketing_campaigns_stopped_by_idx on marketing_campaigns (stopped_by) where stopped_by is not null;
