-- 0284 · Build 2 Smart Stock & Purchase: purchase suggestions. The deterministic engine (consumption,
-- lead time, minimums, expiry) proposes a purchase list; an optional AI explanation (metered, started
-- only by a person, cost recorded here and in the spend ledger) may propose refinements. Nothing is
-- ordered until a permitted person confirms the lines they want, which creates draft orders (law 8).

create table purchase_suggestions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  status text not null default 'open' check (status in ('open', 'ordered', 'dismissed')),
  generated_at timestamptz not null,
  generated_by uuid references users (id),
  -- the engine's parameters and the date it ran for (forecast window, safety, review, lead times)
  params jsonb not null check (jsonb_typeof(params) = 'object'),
  -- the engine's lines (product, supplier, packages, price, reasons, forecast figures)
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  -- totals per currency, in minor units
  totals jsonb not null default '[]' check (jsonb_typeof(totals) = 'array'),
  ai_status text not null default 'none' check (ai_status in ('none', 'done')),
  ai_explanation text check (length(ai_explanation) <= 8000),
  -- the AI's proposed adjustments ({productId, packages, reason}); never applied by themselves
  ai_proposals jsonb check (ai_proposals is null or jsonb_typeof(ai_proposals) = 'array'),
  ai_model text,
  ai_requested_by uuid references users (id),
  ai_requested_at timestamptz,
  ai_amount_cents bigint check (ai_amount_cents >= 0),
  ai_currency char(3) check (ai_currency ~ '^[A-Z]{3}$'),
  decided_at timestamptz,
  decided_by uuid references users (id),
  dismiss_reason text check (length(dismiss_reason) <= 500),
  order_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint purchase_suggestions_decided check ((status = 'open') = (decided_at is null)),
  constraint purchase_suggestions_ai check ((ai_status = 'done') = (ai_requested_at is not null)),
  constraint purchase_suggestions_ai_cost check ((ai_amount_cents is null) = (ai_currency is null))
);
select af_standard_table('purchase_suggestions');
select af_tenant_rls('purchase_suggestions');
create index purchase_suggestions_clinic_idx on purchase_suggestions (clinic_id, generated_at desc, id desc) where deleted_at is null;
create index purchase_suggestions_org_idx on purchase_suggestions (organization_id);
create index purchase_suggestions_generated_by_idx on purchase_suggestions (generated_by) where generated_by is not null;
create index purchase_suggestions_ai_by_idx on purchase_suggestions (ai_requested_by) where ai_requested_by is not null;
create index purchase_suggestions_decided_by_idx on purchase_suggestions (decided_by) where decided_by is not null;

alter table purchase_orders add constraint purchase_orders_suggestion_fk foreign key (suggestion_id) references purchase_suggestions (id);
