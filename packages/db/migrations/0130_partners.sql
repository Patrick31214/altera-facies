-- 0130 · Partners and affiliates (Build 4, screen 16): referral links and codes, privacy-friendly
-- click tracking, attribution of clinics, commission rules (percent or fixed, one-off or recurring,
-- with tiers), the append-only commission ledger, and partner tax and payout data.
-- Program settings (attribution model and window, hold period, minimum payout) live in `settings`
-- under the platform key 'partners.program'. Payouts are `payment_payouts` rows (beneficiary_type 'partner').

-- Commission rules, defined by the Founder. Tiers raise the rate after N sales.
create table commission_rules (
  id uuid primary key default af_uuidv7(),
  name text not null check (length(name) between 1 and 120),
  kind text not null check (kind in ('percent', 'fixed')),
  percent_bp int check (percent_bp between 1 and 10000),
  amount_cents bigint check (amount_cents > 0),
  currency char(3) check (currency ~ '^[A-Z]{3}$'),
  duration text not null check (duration in ('one_off', 'recurring')),
  -- Recurring rules pay on invoices for this many months after the clinic's first paid invoice (null = while it pays).
  recurring_months int check (recurring_months between 1 and 120),
  -- [{"minSales": 50, "percentBp": 2500}] or [{"minSales": 50, "amountCents": 5000}], increasing minSales.
  tiers jsonb not null default '[]'::jsonb check (jsonb_typeof(tiers) = 'array'),
  applies_to text not null default 'any' check (applies_to in ('affiliate', 'partner', 'any')),
  is_default boolean not null default false,
  status text not null default 'active' check (status in ('active', 'archived')),
  description text check (length(description) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint commission_rules_shape check (
    (kind = 'percent' and percent_bp is not null and amount_cents is null)
    or (kind = 'fixed' and amount_cents is not null and currency is not null and percent_bp is null)),
  constraint commission_rules_duration check (duration = 'recurring' or recurring_months is null)
);
select af_standard_table('commission_rules');
create unique index commission_rules_default_key on commission_rules (applies_to) where is_default and deleted_at is null and status = 'active';
create index commission_rules_listing_idx on commission_rules (status, created_at desc, id desc) where deleted_at is null;

-- Partners (distributors, academies, course creators: their own deal terms) and affiliates.
create table partners (
  id uuid primary key default af_uuidv7(),
  kind text not null check (kind in ('affiliate', 'partner')),
  display_name text not null check (length(display_name) between 2 and 200),
  email_ciphertext text not null,
  email_bidx bytea not null,
  -- The partner-portal account: set when the invitation is accepted.
  user_id uuid references users (id),
  invitation_id uuid references invitations (id),
  origin text check (length(origin) <= 120),
  country_code char(2) not null default 'BR' check (country_code ~ '^[A-Z]{2}$'),
  currency char(3) not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'pending' check (status in ('pending', 'active', 'suspended')),
  commission_rule_id uuid references commission_rules (id),
  -- Partners: deal terms shown in the console ("8% por pedido", "licenças Estudante").
  deal_label text check (length(deal_label) <= 120),
  deal_terms text check (length(deal_terms) <= 2000),
  tax_id_type text check (tax_id_type ~ '^[a-z]{2}\.[a-z0-9_]+$'),
  tax_id_ciphertext text,
  tax_id_bidx bytea,
  legal_name text check (length(legal_name) <= 200),
  pix_key_type text check (pix_key_type in ('cpf', 'cnpj', 'email', 'phone', 'random')),
  pix_key_ciphertext text,
  pix_key_hint text check (length(pix_key_hint) <= 40),
  -- Partner abroad: Stripe connected account (payment_accounts row with owner_type 'partner').
  payout_account_id uuid references payment_accounts (id),
  suspended_reason text,
  notes text check (length(notes) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint partners_tax_shape check ((tax_id_ciphertext is null) = (tax_id_type is null)),
  constraint partners_pix_shape check ((pix_key_ciphertext is null) = (pix_key_type is null))
);
select af_standard_table('partners');
create unique index partners_user_key on partners (user_id) where user_id is not null and deleted_at is null;
create unique index partners_email_key on partners (email_bidx) where deleted_at is null;
create index partners_listing_idx on partners (kind, created_at desc, id desc) where deleted_at is null;
create index partners_status_idx on partners (status) where deleted_at is null;
create index partners_invitation_idx on partners (invitation_id) where invitation_id is not null;
create index partners_rule_idx on partners (commission_rule_id) where commission_rule_id is not null;
create index partners_tax_bidx_idx on partners (tax_id_bidx) where tax_id_bidx is not null;
create index partners_payout_account_idx on partners (payout_account_id) where payout_account_id is not null;

-- Referral links and codes. A code works typed at checkout; the slug builds the link.
create table partner_links (
  id uuid primary key default af_uuidv7(),
  partner_id uuid not null references partners (id),
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  label text check (length(label) <= 120),
  -- Where the link lands on the public site ('/' home, '/planos'…): a path, never another origin.
  landing_path text not null default '/' check (landing_path ~ '^/[A-Za-z0-9/_-]*$' and length(landing_path) <= 200),
  utm_source text check (length(utm_source) <= 100),
  utm_medium text check (length(utm_medium) <= 100),
  utm_campaign text check (length(utm_campaign) <= 100),
  status text not null default 'active' check (status in ('active', 'paused')),
  clicks_count bigint not null default 0 check (clicks_count >= 0),
  signups_count bigint not null default 0 check (signups_count >= 0),
  conversions_count bigint not null default 0 check (conversions_count >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('partner_links');
create unique index partner_links_code_key on partner_links (code) where deleted_at is null;
create unique index partner_links_slug_key on partner_links (slug) where deleted_at is null;
create index partner_links_partner_idx on partner_links (partner_id, created_at desc);

-- Click stream (append-only, privacy-friendly: an HMAC of the IP, no cookies of third parties).
create table partner_link_clicks (
  id uuid primary key default af_uuidv7(),
  link_id uuid not null references partner_links (id),
  partner_id uuid not null references partners (id),
  occurred_at timestamptz not null default now(),
  ip_hash bytea,
  visitor_hash bytea,
  referrer_host text check (length(referrer_host) <= 255),
  device text check (device in ('mobile', 'tablet', 'desktop', 'bot', 'unknown'))
);
create trigger af_append_only before update or delete on partner_link_clicks
  for each row execute function af_forbid_mutation();
create index partner_link_clicks_link_idx on partner_link_clicks (link_id, occurred_at desc);
create index partner_link_clicks_partner_idx on partner_link_clicks (partner_id, occurred_at desc);

-- Which partner brought a clinic. One active attribution per clinic; rejections are kept with the reason.
create table partner_attributions (
  id uuid primary key default af_uuidv7(),
  partner_id uuid not null references partners (id),
  link_id uuid references partner_links (id),
  referred_organization_id uuid not null references organizations (id),
  subscription_id uuid references subscriptions (id),
  code_used text not null,
  status text not null check (status in ('active', 'rejected', 'replaced')),
  rejection_reason text check (rejection_reason in ('self_referral', 'same_tax_id', 'same_email_domain', 'same_ip', 'partner_inactive', 'already_attributed')),
  attributed_at timestamptz not null,
  first_paid_at timestamptz,
  paid_invoices int not null default 0 check (paid_invoices >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('partner_attributions');
create unique index partner_attributions_active_key on partner_attributions (referred_organization_id) where status = 'active' and deleted_at is null;
create index partner_attributions_partner_idx on partner_attributions (partner_id, attributed_at desc, id desc);
create index partner_attributions_org_idx on partner_attributions (referred_organization_id);
create index partner_attributions_link_idx on partner_attributions (link_id) where link_id is not null;
create index partner_attributions_subscription_idx on partner_attributions (subscription_id) where subscription_id is not null;

-- The commission ledger: append-only. Accruals from paid invoices, reversals from refunds and
-- chargebacks, Founder adjustments (with reason), payout reservations and their returns.
-- Balance = sum(amount_cents) per partner and currency; an entry counts as available after available_at.
create table commission_entries (
  id uuid primary key default af_uuidv7(),
  partner_id uuid not null references partners (id),
  attribution_id uuid references partner_attributions (id),
  referred_organization_id uuid references organizations (id),
  invoice_id uuid,
  payout_id uuid references payment_payouts (id),
  kind text not null check (kind in ('accrual', 'reversal', 'adjustment', 'payout', 'payout_return')),
  amount_cents bigint not null check (amount_cents <> 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  base_cents bigint,
  rate_bp int,
  rule_id uuid references commission_rules (id),
  tier_index int,
  invoice_sequence int,
  available_at timestamptz not null,
  -- Idempotency of the logical entry ("accrual:<invoice>", "reversal:<invoice>:<n>", "payout:<id>").
  source_key text not null,
  reason text check (length(reason) <= 500),
  actor_user_id uuid references users (id),
  created_at timestamptz not null default now()
);
create trigger af_append_only before update or delete on commission_entries
  for each row execute function af_forbid_mutation();
create unique index commission_entries_source_key on commission_entries (partner_id, source_key);
create index commission_entries_partner_idx on commission_entries (partner_id, created_at desc, id desc);
create index commission_entries_invoice_idx on commission_entries (invoice_id) where invoice_id is not null;
create index commission_entries_attribution_idx on commission_entries (attribution_id) where attribution_id is not null;
create index commission_entries_org_idx on commission_entries (referred_organization_id) where referred_organization_id is not null;
create index commission_entries_payout_idx on commission_entries (payout_id) where payout_id is not null;
create index commission_entries_rule_idx on commission_entries (rule_id) where rule_id is not null;
create index commission_entries_actor_idx on commission_entries (actor_user_id) where actor_user_id is not null;
create index commission_entries_available_idx on commission_entries (available_at) where kind = 'accrual';

grant select, insert, update on commission_rules, partners, partner_links, partner_attributions to af_app;
grant select, insert on partner_link_clicks, commission_entries to af_app;
revoke update on partner_link_clicks, commission_entries from af_app;
