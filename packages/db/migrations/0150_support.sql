-- 0150 · Support center and help (Build 4): tickets with categories, priorities, SLAs, assignment
-- and escalation, macros, AI-suggested replies a human approves, satisfaction ratings, the
-- knowledge base (public and in-app, per locale, with history) and the guided-tour state.
-- Nobody is left unanswered (law 10): every open ticket has a named owner or is escalated.
-- Message bodies may carry health data: they are encrypted per field (law 17); the subject is
-- searchable and must not carry clinical content (the form says so).

create table support_categories (
  id uuid primary key default af_uuidv7(),
  key text not null check (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  -- {"pt-BR": "...", "en": "...", "es": "..."}
  name jsonb not null,
  description jsonb,
  default_priority text not null default 'normal' check (default_priority in ('low', 'normal', 'high', 'urgent')),
  display_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('support_categories');
create unique index support_categories_key on support_categories (key) where deleted_at is null;
create index support_categories_order_idx on support_categories (display_order, id) where deleted_at is null;

-- First-response and resolution targets per priority (minutes; business hours optional).
create table support_sla_policies (
  id uuid primary key default af_uuidv7(),
  priority text not null check (priority in ('low', 'normal', 'high', 'urgent')),
  first_response_minutes int not null check (first_response_minutes between 1 and 43200),
  resolution_minutes int not null check (resolution_minutes between 1 and 129600),
  business_hours boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint support_sla_order check (resolution_minutes >= first_response_minutes)
);
select af_standard_table('support_sla_policies');
create unique index support_sla_policies_priority_key on support_sla_policies (priority) where deleted_at is null;

-- The platform team's support roster: availability, level in the hierarchy and who they escalate to.
create table support_agents (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  status text not null default 'available' check (status in ('available', 'paused', 'offline')),
  level text not null default 'agent' check (level in ('agent', 'lead', 'manager')),
  lead_user_id uuid references users (id),
  max_open int not null default 20 check (max_open between 1 and 500),
  last_assigned_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint support_agents_not_own_lead check (lead_user_id is null or lead_user_id <> user_id)
);
select af_standard_table('support_agents');
create unique index support_agents_user_key on support_agents (user_id) where deleted_at is null;
create index support_agents_lead_idx on support_agents (lead_user_id) where lead_user_id is not null;
create index support_agents_pick_idx on support_agents (status, last_assigned_at) where deleted_at is null;

create sequence support_ticket_number_seq start 1001;

create table support_tickets (
  id uuid primary key default af_uuidv7(),
  number bigint not null default nextval('support_ticket_number_seq'),
  organization_id uuid references organizations (id),
  clinic_id uuid references clinics (id),
  requester_user_id uuid references users (id),
  channel text not null check (channel in ('app', 'whatsapp', 'chat', 'email', 'phone')),
  category_id uuid references support_categories (id),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status text not null default 'open' check (status in ('open', 'pending_customer', 'pending_internal', 'resolved', 'closed')),
  subject text not null check (length(subject) between 3 and 200),
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  assignee_user_id uuid references users (id),
  assigned_at timestamptz,
  escalation_level int not null default 0 check (escalation_level between 0 and 10),
  escalated_at timestamptz,
  escalated_by uuid references users (id),
  first_response_due_at timestamptz not null,
  first_responded_at timestamptz,
  first_response_breached_at timestamptz,
  resolution_due_at timestamptz not null,
  resolution_breached_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  reopened_count int not null default 0,
  last_customer_message_at timestamptz,
  last_agent_message_at timestamptz,
  -- Who must act next: the team ('agent') or the clinic ('customer').
  awaiting text not null default 'agent' check (awaiting in ('agent', 'customer', 'none')),
  satisfaction_score smallint check (satisfaction_score between 1 and 5),
  satisfaction_comment_ciphertext text,
  rated_at timestamptz,
  -- Non-clinical context (plan, city, customer since) and automatic diagnostics (codes).
  context jsonb not null default '{}'::jsonb,
  diagnostics text[] not null default '{}',
  attachments jsonb not null default '[]'::jsonb,
  external_ref text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('support_tickets');
create unique index support_tickets_number_key on support_tickets (number);
create unique index support_tickets_external_key on support_tickets (channel, external_ref) where external_ref is not null;
create index support_tickets_org_idx on support_tickets (organization_id, created_at desc, id desc);
create index support_tickets_clinic_idx on support_tickets (clinic_id) where clinic_id is not null;
create index support_tickets_requester_idx on support_tickets (requester_user_id) where requester_user_id is not null;
create index support_tickets_category_idx on support_tickets (category_id) where category_id is not null;
create index support_tickets_assignee_idx on support_tickets (assignee_user_id, status) where assignee_user_id is not null;
create index support_tickets_escalated_by_idx on support_tickets (escalated_by) where escalated_by is not null;
create index support_tickets_queue_idx on support_tickets (status, priority, created_at desc, id desc) where deleted_at is null;
create index support_tickets_channel_idx on support_tickets (channel, created_at desc, id desc) where deleted_at is null;
create index support_tickets_open_due_idx on support_tickets (first_response_due_at) where status in ('open', 'pending_internal') and first_responded_at is null;
create index support_tickets_resolution_due_idx on support_tickets (resolution_due_at) where status in ('open', 'pending_internal', 'pending_customer');
create index support_tickets_recent_idx on support_tickets (created_at desc, id desc);
create index support_tickets_subject_fts on support_tickets using gin (to_tsvector('simple', subject));
select af_tenant_rls('support_tickets');

create table support_messages (
  id uuid primary key default af_uuidv7(),
  ticket_id uuid not null references support_tickets (id),
  organization_id uuid references organizations (id),
  author_type text not null check (author_type in ('customer', 'agent', 'system')),
  author_user_id uuid references users (id),
  visibility text not null default 'public' check (visibility in ('public', 'internal')),
  body_ciphertext text not null,
  macro_id uuid,
  suggestion_id uuid,
  attachments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('support_messages');
create index support_messages_ticket_idx on support_messages (ticket_id, created_at, id);
create index support_messages_org_idx on support_messages (organization_id) where organization_id is not null;
create index support_messages_author_idx on support_messages (author_user_id) where author_user_id is not null;
create index support_messages_macro_idx on support_messages (macro_id) where macro_id is not null;
create index support_messages_suggestion_idx on support_messages (suggestion_id) where suggestion_id is not null;
-- Internal notes are visible only to the platform team (defense in depth beyond the handlers).
alter table support_messages enable row level security;
create policy tenant_isolation on support_messages
  using (af_rls_allows(organization_id) and (visibility = 'public' or af_current_scope() in ('platform', 'system')))
  with check (af_rls_allows(organization_id));

create table support_macros (
  id uuid primary key default af_uuidv7(),
  name text not null check (length(name) between 2 and 120),
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  -- Template with {{customer_name}}, {{clinic_name}}, {{ticket_number}}, {{agent_name}}.
  body text not null check (length(body) between 1 and 10000),
  category_id uuid references support_categories (id),
  set_status text check (set_status in ('pending_customer', 'resolved')),
  usage_count int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('support_macros');
create unique index support_macros_name_key on support_macros (locale, lower(name)) where deleted_at is null;
create index support_macros_category_idx on support_macros (category_id) where category_id is not null;

-- Knowledge base: an article and its per-locale versions (draft → published, history kept).
create table help_articles (
  id uuid primary key default af_uuidv7(),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  category_id uuid references support_categories (id),
  audience text not null default 'both' check (audience in ('public', 'in_app', 'both')),
  position int not null default 0,
  view_count bigint not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('help_articles');
create unique index help_articles_slug_key on help_articles (slug) where deleted_at is null;
create index help_articles_category_idx on help_articles (category_id, position) where deleted_at is null;

create table help_article_versions (
  id uuid primary key default af_uuidv7(),
  article_id uuid not null references help_articles (id),
  locale text not null check (locale in ('pt-BR', 'en', 'es')),
  version int not null check (version > 0),
  status text not null default 'draft' check (status in ('draft', 'published', 'superseded')),
  title text not null check (length(title) between 3 and 200),
  summary text not null default '' check (length(summary) <= 500),
  body text not null check (length(body) <= 100000),
  published_at timestamptz,
  published_by uuid references users (id),
  search_vector tsvector generated always as (
    to_tsvector(
      case locale when 'pt-BR' then 'portuguese'::regconfig when 'es' then 'spanish'::regconfig else 'english'::regconfig end,
      title || ' ' || summary || ' ' || body)
  ) stored,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('help_article_versions');
create unique index help_article_versions_key on help_article_versions (article_id, locale, version);
create unique index help_article_versions_one_published on help_article_versions (article_id, locale) where status = 'published' and deleted_at is null;
create unique index help_article_versions_one_draft on help_article_versions (article_id, locale) where status = 'draft' and deleted_at is null;
create index help_article_versions_published_by_idx on help_article_versions (published_by) where published_by is not null;
create index help_article_versions_search_idx on help_article_versions using gin (search_vector) where status = 'published';
create index help_article_versions_locale_idx on help_article_versions (locale, status);

-- AI-suggested replies: requested by a person (or a rule the Founder set), always decided by a person.
create table support_reply_suggestions (
  id uuid primary key default af_uuidv7(),
  ticket_id uuid not null references support_tickets (id),
  organization_id uuid references organizations (id),
  status text not null default 'requested' check (status in ('requested', 'suggested', 'approved', 'edited', 'discarded', 'failed')),
  trigger text not null default 'human' check (trigger in ('human', 'rule')),
  requested_by uuid references users (id),
  body_ciphertext text,
  article_id uuid references help_articles (id),
  model text,
  credits int not null default 0 check (credits >= 0),
  failure_code text,
  decided_by uuid references users (id),
  decided_at timestamptz,
  message_id uuid references support_messages (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('support_reply_suggestions');
create index support_suggestions_ticket_idx on support_reply_suggestions (ticket_id, created_at desc);
create index support_suggestions_org_idx on support_reply_suggestions (organization_id) where organization_id is not null;
create index support_suggestions_requested_by_idx on support_reply_suggestions (requested_by) where requested_by is not null;
create index support_suggestions_article_idx on support_reply_suggestions (article_id) where article_id is not null;
create index support_suggestions_decided_by_idx on support_reply_suggestions (decided_by) where decided_by is not null;
create index support_suggestions_message_idx on support_reply_suggestions (message_id) where message_id is not null;
select af_tenant_rls('support_reply_suggestions');

-- Guided tour of the help page, per person: can be skipped and resumed.
create table help_tour_progress (
  id uuid primary key default af_uuidv7(),
  user_id uuid not null references users (id),
  tour_key text not null check (tour_key ~ '^[a-z][a-z0-9_]*$'),
  step int not null default 0 check (step >= 0),
  skipped_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('help_tour_progress');
create unique index help_tour_progress_key on help_tour_progress (user_id, tour_key) where deleted_at is null;

grant select, insert, update on support_categories, support_sla_policies, support_agents, support_tickets, support_messages,
  support_macros, help_articles, help_article_versions, support_reply_suggestions, help_tour_progress to af_app;
grant usage, select on sequence support_ticket_number_seq to af_app;
