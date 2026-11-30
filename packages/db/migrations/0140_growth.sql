-- 0140 · Growth (Build 4): the pre-launch site content per country and language, the waitlist with
-- double opt-in and consent records (LGPD/GDPR), first-party analytics without personal data, the
-- sales lead pipeline, sales agents and workers, targets, agent commissions, work queues with SLAs
-- and temporary access links. Personal data is encrypted per field with blind indexes.

-- ── Pre-launch site content (versioned; one published version per country and language) ──
create table site_contents (
  id uuid primary key default af_uuidv7(),
  country_code char(2) not null check (country_code ~ '^[A-Z]{2}$'),
  locale text not null check (locale in ('pt-BR', 'en', 'es')),
  version int not null check (version > 0),
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  content jsonb not null,
  launch_at timestamptz,
  note text check (length(note) <= 500),
  published_at timestamptz,
  published_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('site_contents');
create unique index site_contents_version_key on site_contents (country_code, locale, version);
create unique index site_contents_one_published on site_contents (country_code, locale) where status = 'published' and deleted_at is null;
create index site_contents_published_by_idx on site_contents (published_by) where published_by is not null;

-- ── Waitlist ──────────────────────────────────────────────────────────────────────
create sequence waitlist_signup_seq;
grant usage, select on sequence waitlist_signup_seq to af_app;

create table waitlist_entries (
  id uuid primary key default af_uuidv7(),
  country_code char(2) not null check (country_code ~ '^[A-Z]{2}$'),
  locale text not null check (locale in ('pt-BR', 'en', 'es')),
  email_ciphertext text,
  email_bidx bytea,
  name_ciphertext text,
  phone_ciphertext text,
  profession text check (length(profession) <= 80),
  clinic_name text check (length(clinic_name) <= 200),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'invited', 'converted', 'unsubscribed', 'erased')),
  signup_seq bigint not null default nextval('waitlist_signup_seq'),
  -- Queue order: lower is earlier. signup_seq minus the referral bonus (kept in sync on every change).
  priority_score bigint not null,
  referral_code text not null check (referral_code ~ '^[A-Z0-9]{6,16}$'),
  referred_by_id uuid references waitlist_entries (id),
  referrals_count int not null default 0 check (referrals_count >= 0),
  confirm_token_hash bytea,
  unsubscribe_token_hash bytea not null,
  confirmation_sent_at timestamptz,
  reminders_sent int not null default 0,
  confirmed_at timestamptz,
  invited_at timestamptz,
  unsubscribed_at timestamptz,
  erased_at timestamptz,
  utm jsonb not null default '{}'::jsonb,
  ip_hash bytea,
  lead_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('waitlist_entries');
create unique index waitlist_entries_email_key on waitlist_entries (email_bidx) where email_bidx is not null and deleted_at is null;
create unique index waitlist_entries_referral_code_key on waitlist_entries (referral_code);
create unique index waitlist_entries_confirm_token_key on waitlist_entries (confirm_token_hash) where confirm_token_hash is not null;
create unique index waitlist_entries_unsubscribe_token_key on waitlist_entries (unsubscribe_token_hash);
create index waitlist_entries_queue_idx on waitlist_entries (priority_score, signup_seq) where status in ('confirmed', 'invited') and deleted_at is null;
create index waitlist_entries_listing_idx on waitlist_entries (created_at desc, id desc);
create index waitlist_entries_country_idx on waitlist_entries (country_code, status, created_at desc);
create index waitlist_entries_referred_by_idx on waitlist_entries (referred_by_id) where referred_by_id is not null;
create index waitlist_entries_pending_idx on waitlist_entries (status, created_at) where status = 'pending';
create index waitlist_entries_lead_idx on waitlist_entries (lead_id) where lead_id is not null;

-- Consent records (append-only): every grant and withdrawal, with the text version shown.
create table consent_records (
  id uuid primary key default af_uuidv7(),
  subject_type text not null check (subject_type in ('waitlist_entry', 'lead')),
  subject_id uuid not null,
  purpose text not null check (purpose in ('privacy', 'marketing')),
  granted boolean not null,
  text_version text not null check (length(text_version) between 1 and 40),
  locale text not null,
  country_code char(2) not null,
  legal_basis text not null check (legal_basis in ('consent', 'contract', 'legitimate_interest')),
  source text not null check (source in ('site', 'email_link', 'founder', 'system')),
  ip_hash bytea,
  occurred_at timestamptz not null default now()
);
create trigger af_append_only before update or delete on consent_records
  for each row execute function af_forbid_mutation();
create index consent_records_subject_idx on consent_records (subject_type, subject_id, occurred_at desc);

-- ── First-party analytics (no cookies, no personal data, no third parties) ───────────
-- A random salt per day hashes the visitor; the salt is destroyed after two days (security secret),
-- so hashes of different days can never be linked.
create table analytics_salts (
  day date primary key,
  salt bytea not null,
  created_at timestamptz not null default now()
);

create table site_events (
  id uuid not null default af_uuidv7(),
  occurred_at timestamptz not null default now(),
  type text not null check (type in ('pageview', 'cta_click', 'video_play', 'form_start', 'form_submit')),
  path text not null check (length(path) <= 300),
  country_code char(2),
  locale text,
  referrer_host text check (length(referrer_host) <= 200),
  utm_source text check (length(utm_source) <= 100),
  utm_medium text check (length(utm_medium) <= 100),
  utm_campaign text check (length(utm_campaign) <= 100),
  session_hash bytea not null,
  visitor_hash bytea not null,
  primary key (id, occurred_at)
) partition by range (occurred_at);
create table site_events_default partition of site_events default;
create index site_events_time_idx on site_events (occurred_at);
create trigger af_append_only before update or delete on site_events
  for each row execute function af_forbid_mutation();
select af_ensure_monthly_partitions('site_events', 1, 3);

-- Daily rollups (derived from site_events by the worker; replaced idempotently per day).
create table site_metrics_daily (
  day date not null,
  country_code text not null default '',
  locale text not null default '',
  utm_source text not null default '',
  utm_campaign text not null default '',
  pageviews bigint not null default 0,
  sessions bigint not null default 0,
  visitors bigint not null default 0,
  cta_clicks bigint not null default 0,
  video_plays bigint not null default 0,
  form_starts bigint not null default 0,
  form_submits bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (day, country_code, locale, utm_source, utm_campaign)
);
create trigger af_no_delete before delete on site_metrics_daily for each row execute function af_forbid_delete();

-- ── Sales: agents, leads, activities, targets, commissions ────────────────────────
create table sales_agents (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  kind text not null check (kind in ('autonomous', 'employee')),
  level text not null default 'agent' check (level in ('manager', 'lead', 'agent')),
  manager_user_id uuid references users (id),
  countries text[] not null default '{}',
  region text check (length(region) <= 120),
  commission_bp int not null default 0 check (commission_bp between 0 and 10000),
  -- 0 = only the first paid invoice; N = every paid invoice during N months.
  commission_months int not null default 12 check (commission_months between 0 and 120),
  status text not null default 'active' check (status in ('active', 'paused')),
  demo_organization_id uuid references organizations (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('sales_agents');
create unique index sales_agents_user_key on sales_agents (user_id) where deleted_at is null;
create index sales_agents_manager_idx on sales_agents (manager_user_id) where manager_user_id is not null;
create index sales_agents_demo_org_idx on sales_agents (demo_organization_id) where demo_organization_id is not null;

create table leads (
  id uuid primary key default af_uuidv7(),
  source text not null check (source in ('waitlist', 'site', 'manual', 'import', 'referral')),
  waitlist_entry_id uuid references waitlist_entries (id),
  country_code char(2) not null check (country_code ~ '^[A-Z]{2}$'),
  locale text not null default 'pt-BR',
  name_ciphertext text not null,
  email_ciphertext text,
  email_bidx bytea,
  phone_ciphertext text,
  phone_bidx bytea,
  clinic_name text check (length(clinic_name) <= 200),
  profession text check (length(profession) <= 80),
  stage text not null default 'new' check (stage in ('new', 'contacted', 'demo_scheduled', 'demo_done', 'trial', 'won', 'lost')),
  lost_reason text check (lost_reason in ('price', 'timing', 'competitor', 'no_fit', 'no_response', 'other')),
  lost_note text check (length(lost_note) <= 500),
  owner_user_id uuid references users (id),
  organization_id uuid references organizations (id),
  subscription_id uuid references subscriptions (id),
  next_action text check (length(next_action) <= 300),
  next_action_due_at timestamptz,
  demo_at timestamptz,
  won_at timestamptz,
  lost_at timestamptz,
  mrr_cents bigint check (mrr_cents >= 0),
  currency char(3),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('leads');
create index leads_owner_idx on leads (owner_user_id, stage, updated_at desc) where deleted_at is null;
create index leads_listing_idx on leads (created_at desc, id desc);
create index leads_stage_idx on leads (stage, country_code, created_at desc) where deleted_at is null;
create index leads_email_bidx_idx on leads (email_bidx) where email_bidx is not null;
create index leads_phone_bidx_idx on leads (phone_bidx) where phone_bidx is not null;
create index leads_waitlist_idx on leads (waitlist_entry_id) where waitlist_entry_id is not null;
create index leads_org_idx on leads (organization_id) where organization_id is not null;
create index leads_subscription_idx on leads (subscription_id) where subscription_id is not null;
create index leads_due_idx on leads (next_action_due_at) where next_action_due_at is not null and deleted_at is null;
select af_tenant_rls('leads');
alter table waitlist_entries add constraint waitlist_entries_lead_fk foreign key (lead_id) references leads (id);

create table lead_activities (
  id uuid primary key default af_uuidv7(),
  lead_id uuid not null references leads (id),
  kind text not null check (kind in ('note', 'call', 'email', 'whatsapp', 'meeting', 'demo', 'stage_change', 'assignment', 'trial')),
  body text check (length(body) <= 4000),
  occurred_at timestamptz not null default now(),
  actor_user_id uuid references users (id),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('lead_activities');
create index lead_activities_lead_idx on lead_activities (lead_id, occurred_at desc, id desc);
create index lead_activities_actor_idx on lead_activities (actor_user_id) where actor_user_id is not null;

create table sales_targets (
  id uuid primary key default af_uuidv7(),
  agent_id uuid not null references sales_agents (id),
  period_start date not null,
  period_end date not null,
  metric text not null check (metric in ('conversions', 'demos', 'mrr_cents')),
  target bigint not null check (target > 0),
  currency char(3),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint sales_targets_period check (period_end >= period_start),
  constraint sales_targets_currency check ((metric = 'mrr_cents') = (currency is not null))
);
select af_standard_table('sales_targets');
create unique index sales_targets_key on sales_targets (agent_id, period_start, metric) where deleted_at is null;

-- Agent commission ledger (append-only): accruals from paid invoices, reversals, adjustments.
create table sales_commissions (
  id uuid primary key default af_uuidv7(),
  agent_id uuid not null references sales_agents (id),
  lead_id uuid references leads (id),
  organization_id uuid references organizations (id),
  invoice_ref text,
  kind text not null check (kind in ('accrual', 'reversal', 'adjustment')),
  base_cents bigint not null,
  rate_bp int not null default 0,
  amount_cents bigint not null,
  currency char(3) not null,
  reason text,
  idempotency_key text not null,
  occurred_at timestamptz not null default now(),
  created_by uuid
);
create trigger af_append_only before update or delete on sales_commissions
  for each row execute function af_forbid_mutation();
create unique index sales_commissions_idempotency_key on sales_commissions (idempotency_key);
create index sales_commissions_agent_idx on sales_commissions (agent_id, occurred_at desc);
create index sales_commissions_lead_idx on sales_commissions (lead_id) where lead_id is not null;
create index sales_commissions_org_idx on sales_commissions (organization_id) where organization_id is not null;
select af_tenant_rls('sales_commissions');
-- A commission included in a payout (append-only; a commission is in at most one live payout:
-- a failed or canceled payout releases it, checked by the payout's status).
create table sales_payout_items (
  id uuid primary key default af_uuidv7(),
  payout_id uuid not null references payment_payouts (id),
  commission_id uuid not null references sales_commissions (id),
  created_at timestamptz not null default now()
);
create trigger af_append_only before update or delete on sales_payout_items
  for each row execute function af_forbid_mutation();
create index sales_payout_items_payout_idx on sales_payout_items (payout_id);
create index sales_payout_items_commission_idx on sales_payout_items (commission_id);

-- ── Work queues with SLAs ─────────────────────────────────────────────────────────
create table work_queue_settings (
  id uuid primary key default af_uuidv7(),
  queue text not null check (queue in ('lead_contact', 'demo_follow_up', 'trial_follow_up', 'waitlist_invite', 'custom')),
  sla_minutes int not null check (sla_minutes between 5 and 43200),
  warn_minutes int not null check (warn_minutes between 0 and 43200),
  escalate boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('work_queue_settings');
create unique index work_queue_settings_key on work_queue_settings (queue) where deleted_at is null;

create table work_queue_items (
  id uuid primary key default af_uuidv7(),
  queue text not null check (queue in ('lead_contact', 'demo_follow_up', 'trial_follow_up', 'waitlist_invite', 'custom')),
  subject_type text not null check (subject_type in ('lead', 'waitlist_entry', 'none')),
  subject_id uuid,
  title text not null check (length(title) between 1 and 300),
  assignee_user_id uuid references users (id),
  due_at timestamptz not null,
  status text not null default 'open' check (status in ('open', 'done', 'canceled')),
  warned_at timestamptz,
  breached_at timestamptz,
  escalated_to_user_id uuid references users (id),
  escalated_at timestamptz,
  done_at timestamptz,
  done_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('work_queue_items');
create index work_queue_items_open_idx on work_queue_items (due_at) where status = 'open' and deleted_at is null;
create index work_queue_items_assignee_idx on work_queue_items (assignee_user_id, status, due_at);
create index work_queue_items_subject_idx on work_queue_items (subject_type, subject_id) where subject_id is not null;
create index work_queue_items_escalated_idx on work_queue_items (escalated_to_user_id) where escalated_to_user_id is not null;
create index work_queue_items_done_by_idx on work_queue_items (done_by) where done_by is not null;
create unique index work_queue_items_one_open on work_queue_items (queue, subject_type, subject_id) where status = 'open' and subject_id is not null and deleted_at is null;

-- ── Temporary access by link (screen 17) ──────────────────────────────────────────
create table temporary_access_links (
  id uuid primary key default af_uuidv7(),
  invitation_id uuid not null references invitations (id),
  name text not null check (length(name) between 2 and 120),
  phone_ciphertext text,
  permissions text[] not null check (cardinality(permissions) between 1 and 100),
  access_expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('temporary_access_links');
create index temporary_access_links_invitation_idx on temporary_access_links (invitation_id);
create index temporary_access_links_revoked_by_idx on temporary_access_links (revoked_by) where revoked_by is not null;
create index temporary_access_links_recent_idx on temporary_access_links (created_at desc);

grant select, insert, update on site_contents, waitlist_entries, consent_records, site_events, site_metrics_daily, sales_agents,
  leads, lead_activities, sales_targets, sales_commissions, sales_payout_items, work_queue_settings, work_queue_items,
  temporary_access_links to af_app;
grant select, insert, update, delete on analytics_salts to af_app;
revoke update on consent_records, site_events, sales_commissions, sales_payout_items from af_app;

