-- 0281 · Build 2 Smart Stock & Purchase: purchase orders of a unit (draft → sent → partially/fully
-- received → closed, or cancelled with a reason), their lines and the receipts. A receipt creates the
-- lots (lot code, expiry, invoice) through the stock receiving logic; receipts are an append-only
-- history (a wrong receipt is corrected with a stock adjustment, never rewritten).

create table purchase_order_counters (
  organization_id uuid primary key references organizations (id),
  last_number int not null default 0
);
alter table purchase_order_counters enable row level security;
create policy tenant_isolation on purchase_order_counters using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));
create trigger af_no_delete before delete on purchase_order_counters for each row execute function af_forbid_delete();

create table purchase_orders (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  -- human-friendly number per organization ("pedido 37")
  number int not null check (number >= 1),
  supplier_id uuid not null references suppliers (id),
  status text not null default 'draft' check (status in ('draft', 'sent', 'partially_received', 'received', 'closed', 'cancelled')),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  expected_on date,
  source text not null default 'manual' check (source in ('manual', 'suggestion')),
  suggestion_id uuid,
  notes text check (length(notes) <= 2000),
  sent_at timestamptz,
  sent_by uuid references users (id),
  received_at timestamptz,
  closed_at timestamptz,
  closed_by uuid references users (id),
  close_reason text check (length(close_reason) <= 500),
  cancelled_at timestamptz,
  cancelled_by uuid references users (id),
  cancel_reason text check (length(cancel_reason) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint purchase_orders_sent check ((status in ('draft', 'cancelled')) or sent_at is not null),
  constraint purchase_orders_cancelled check ((status = 'cancelled') = (cancelled_at is not null and cancel_reason is not null)),
  constraint purchase_orders_closed check ((status = 'closed') = (closed_at is not null))
);
select af_standard_table('purchase_orders');
select af_tenant_rls('purchase_orders');
create unique index purchase_orders_number on purchase_orders (organization_id, number);
create index purchase_orders_clinic_idx on purchase_orders (clinic_id, created_at desc, id desc);
create index purchase_orders_clinic_status_idx on purchase_orders (clinic_id, status, created_at desc, id desc) where deleted_at is null;
create index purchase_orders_supplier_idx on purchase_orders (supplier_id, created_at desc);
create index purchase_orders_suggestion_idx on purchase_orders (suggestion_id) where suggestion_id is not null;
create index purchase_orders_org_idx on purchase_orders (organization_id);
create index purchase_orders_sent_by_idx on purchase_orders (sent_by) where sent_by is not null;
create index purchase_orders_closed_by_idx on purchase_orders (closed_by) where closed_by is not null;
create index purchase_orders_cancelled_by_idx on purchase_orders (cancelled_by) where cancelled_by is not null;

create table purchase_order_lines (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  order_id uuid not null references purchase_orders (id),
  product_id uuid not null references products (id),
  position int not null check (position >= 0),
  packages_ordered int not null check (packages_ordered between 1 and 100000),
  packages_received int not null default 0 check (packages_received >= 0),
  -- price of one sealed package (null until known, e.g. confirmed on the invoice)
  unit_price_cents bigint check (unit_price_cents >= 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  notes text check (length(notes) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('purchase_order_lines');
select af_tenant_rls('purchase_order_lines');
create index purchase_order_lines_order_idx on purchase_order_lines (order_id, position, id) where deleted_at is null;
create index purchase_order_lines_product_idx on purchase_order_lines (product_id);
create index purchase_order_lines_org_idx on purchase_order_lines (organization_id);

create table purchase_receipts (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  order_id uuid not null references purchase_orders (id),
  received_at timestamptz not null,
  received_by uuid references users (id),
  invoice_number text check (length(invoice_number) <= 60),
  invoice_date date,
  -- the invoice total as printed (may include freight and taxes)
  invoice_total_cents bigint check (invoice_total_cents >= 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  notes text check (length(notes) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid
);
create trigger af_append_only before update or delete on purchase_receipts for each row execute function af_forbid_mutation();
alter table purchase_receipts enable row level security;
create policy tenant_isolation on purchase_receipts using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));
create index purchase_receipts_order_idx on purchase_receipts (order_id, received_at desc);
create index purchase_receipts_clinic_idx on purchase_receipts (clinic_id, received_at desc);
create index purchase_receipts_org_idx on purchase_receipts (organization_id);
create index purchase_receipts_received_by_idx on purchase_receipts (received_by) where received_by is not null;

create table purchase_receipt_lines (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  receipt_id uuid not null references purchase_receipts (id),
  order_line_id uuid not null references purchase_order_lines (id),
  product_id uuid not null references products (id),
  lot_id uuid not null references stock_lots (id),
  packages int not null check (packages > 0),
  quantity numeric(14, 3) not null check (quantity > 0),
  unit_price_cents bigint check (unit_price_cents >= 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  created_by uuid
);
create trigger af_append_only before update or delete on purchase_receipt_lines for each row execute function af_forbid_mutation();
alter table purchase_receipt_lines enable row level security;
create policy tenant_isolation on purchase_receipt_lines using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));
create index purchase_receipt_lines_receipt_idx on purchase_receipt_lines (receipt_id);
create index purchase_receipt_lines_order_line_idx on purchase_receipt_lines (order_line_id);
create index purchase_receipt_lines_lot_idx on purchase_receipt_lines (lot_id);
create index purchase_receipt_lines_product_idx on purchase_receipt_lines (product_id);
create index purchase_receipt_lines_org_idx on purchase_receipt_lines (organization_id);

-- Lots received through an order point at it.
alter table stock_lots add constraint stock_lots_purchase_order_fk foreign key (purchase_order_id) references purchase_orders (id) not valid;
create index stock_lots_purchase_order_idx on stock_lots (purchase_order_id) where purchase_order_id is not null;
