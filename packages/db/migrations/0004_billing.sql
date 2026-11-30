-- 0004 · Commercial model, entirely configured by the Founder: plans, entitlements,
-- promo codes and links, redemptions and clinic subscriptions. Money is integer cents.

create table plans (
  id uuid primary key default af_uuidv7(),
  code text not null check (code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null check (length(name) between 1 and 100),
  description text,
  currency char(3) not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  price_monthly_cents bigint not null check (price_monthly_cents >= 0),
  price_annual_cents bigint not null check (price_annual_cents >= 0),
  trial_days int not null default 0 check (trial_days between 0 and 365),
  visibility text not null default 'public' check (visibility in ('public', 'hidden', 'promotional')),
  status text not null default 'draft' check (status in ('draft', 'active', 'archived')),
  available_from timestamptz,
  available_until timestamptz,
  display_order int not null default 0,
  promo_label text,
  base_plan_id uuid references plans (id),
  archived_at timestamptz,
  archived_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint plans_window check (available_until is null or available_from is null or available_until > available_from)
);
select af_standard_table('plans');
create unique index plans_code_key on plans (code) where deleted_at is null;
create index plans_listing_idx on plans (status, display_order, id) where deleted_at is null;
create index plans_base_plan_idx on plans (base_plan_id) where base_plan_id is not null;
create index plans_visibility_idx on plans (visibility) where deleted_at is null;

-- Entitlements: module switches (enabled) and limits (limit_value; null = unlimited).
create table plan_entitlements (
  id uuid primary key default af_uuidv7(),
  plan_id uuid not null references plans (id),
  entitlement_key text not null check (entitlement_key ~ '^[a-z][a-z0-9_]*\.[a-z0-9_]+$'),
  enabled boolean not null default true,
  limit_value bigint check (limit_value is null or limit_value >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('plan_entitlements');
create unique index plan_entitlements_key on plan_entitlements (plan_id, entitlement_key) where deleted_at is null;

create table promo_codes (
  id uuid primary key default af_uuidv7(),
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'),
  description text,
  discount_kind text not null check (discount_kind in ('percent', 'fixed')),
  percent_bp int check (percent_bp between 1 and 10000),
  amount_off_cents bigint check (amount_off_cents > 0),
  currency char(3) not null default 'BRL',
  duration_cycles int check (duration_cycles is null or duration_cycles > 0),
  max_redemptions int check (max_redemptions is null or max_redemptions > 0),
  per_customer_limit int not null default 1 check (per_customer_limit > 0),
  valid_from timestamptz,
  valid_until timestamptz,
  first_purchase_only boolean not null default false,
  all_plans boolean not null default true,
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  redemptions_count int not null default 0 check (redemptions_count >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint promo_codes_discount_shape check (
    (discount_kind = 'percent' and percent_bp is not null and amount_off_cents is null)
    or (discount_kind = 'fixed' and amount_off_cents is not null and percent_bp is null)
  ),
  constraint promo_codes_window check (valid_until is null or valid_from is null or valid_until > valid_from),
  constraint promo_codes_capacity check (max_redemptions is null or redemptions_count <= max_redemptions)
);
select af_standard_table('promo_codes');
create unique index promo_codes_code_key on promo_codes (code) where deleted_at is null;
create index promo_codes_listing_idx on promo_codes (created_at desc, id desc) where deleted_at is null;
create index promo_codes_status_idx on promo_codes (status) where deleted_at is null;

-- Eligible plans when all_plans = false.
create table promo_code_plans (
  id uuid primary key default af_uuidv7(),
  promo_code_id uuid not null references promo_codes (id),
  plan_id uuid not null references plans (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('promo_code_plans');
create unique index promo_code_plans_key on promo_code_plans (promo_code_id, plan_id) where deleted_at is null;
create index promo_code_plans_plan_idx on promo_code_plans (plan_id);

-- Promo links: a URL with the code pre-applied and campaign tags.
create table promo_links (
  id uuid primary key default af_uuidv7(),
  promo_code_id uuid not null references promo_codes (id),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  plan_id uuid references plans (id),
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  ref text,
  status text not null default 'active' check (status in ('active', 'paused')),
  clicks_count bigint not null default 0 check (clicks_count >= 0),
  conversions_count bigint not null default 0 check (conversions_count >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('promo_links');
create unique index promo_links_slug_key on promo_links (slug) where deleted_at is null;
create index promo_links_code_idx on promo_links (promo_code_id, created_at desc);
create index promo_links_plan_idx on promo_links (plan_id) where plan_id is not null;

-- Click stream (append-only). Counters on promo_links are updated in the same transaction.
create table promo_link_clicks (
  id uuid primary key default af_uuidv7(),
  promo_link_id uuid not null references promo_links (id),
  occurred_at timestamptz not null default now(),
  ip_hash bytea,
  user_agent text,
  referrer text
);
create trigger af_append_only before update or delete on promo_link_clicks
  for each row execute function af_forbid_mutation();
create index promo_link_clicks_link_idx on promo_link_clicks (promo_link_id, occurred_at desc);

create table subscriptions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  plan_id uuid not null references plans (id),
  status text not null check (status in ('trialing', 'active', 'past_due', 'paused', 'canceled')),
  billing_cycle text not null check (billing_cycle in ('monthly', 'annual')),
  currency char(3) not null default 'BRL',
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  promo_code_id uuid references promo_codes (id),
  discount_kind text check (discount_kind in ('percent', 'fixed')),
  discount_percent_bp int,
  discount_amount_cents bigint,
  discount_cycles_remaining int,
  trial_ends_at timestamptz,
  started_at timestamptz not null default now(),
  current_period_start timestamptz not null,
  current_period_end timestamptz not null,
  canceled_at timestamptz,
  cancel_reason text,
  ended_at timestamptz,
  provider text,
  provider_ref text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint subscriptions_period check (current_period_end > current_period_start)
);
select af_standard_table('subscriptions');
-- One live subscription per organization.
create unique index subscriptions_one_live_per_org on subscriptions (organization_id)
  where deleted_at is null and status <> 'canceled';
create index subscriptions_org_idx on subscriptions (organization_id, created_at desc);
create index subscriptions_plan_idx on subscriptions (plan_id);
create index subscriptions_status_idx on subscriptions (status) where deleted_at is null;
create index subscriptions_promo_idx on subscriptions (promo_code_id) where promo_code_id is not null;
create index subscriptions_started_idx on subscriptions (started_at);
select af_tenant_rls('subscriptions');

-- Per-subscription entitlement adjustments (e.g. extra seats negotiated by the Founder).
create table subscription_entitlement_overrides (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  subscription_id uuid not null references subscriptions (id),
  entitlement_key text not null,
  enabled boolean not null default true,
  limit_value bigint check (limit_value is null or limit_value >= 0),
  reason text,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('subscription_entitlement_overrides');
create unique index subscription_overrides_key on subscription_entitlement_overrides (subscription_id, entitlement_key)
  where deleted_at is null;
create index subscription_overrides_org_idx on subscription_entitlement_overrides (organization_id);
select af_tenant_rls('subscription_entitlement_overrides');

create table redemptions (
  id uuid primary key default af_uuidv7(),
  promo_code_id uuid not null references promo_codes (id),
  promo_link_id uuid references promo_links (id),
  organization_id uuid not null references organizations (id),
  subscription_id uuid references subscriptions (id),
  plan_id uuid not null references plans (id),
  redeemed_by uuid references users (id),
  redeemed_at timestamptz not null default now(),
  discount_kind text not null check (discount_kind in ('percent', 'fixed')),
  percent_bp int,
  amount_off_cents bigint,
  duration_cycles int,
  status text not null default 'active' check (status in ('active', 'completed', 'voided')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('redemptions');
create index redemptions_code_idx on redemptions (promo_code_id, redeemed_at desc, id desc);
create index redemptions_org_idx on redemptions (organization_id, promo_code_id);
create index redemptions_link_idx on redemptions (promo_link_id) where promo_link_id is not null;
create index redemptions_subscription_idx on redemptions (subscription_id) where subscription_id is not null;
create index redemptions_plan_idx on redemptions (plan_id);
create index redemptions_redeemed_by_idx on redemptions (redeemed_by) where redeemed_by is not null;
create index redemptions_recent_idx on redemptions (redeemed_at desc, id desc);
select af_tenant_rls('redemptions');
