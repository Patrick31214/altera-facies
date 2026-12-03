-- 0280 · Build 2 Smart Stock & Purchase: suppliers (shared by every unit of the organization) and the
-- products each one supplies, with the supplier's code, lead time and the last price paid (per sealed
-- package, integer minor units + ISO 4217 currency). Supplier data is business data (no health data).

create table suppliers (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  name text not null check (length(name) between 1 and 160),
  legal_name text check (length(legal_name) <= 200),
  -- business registration (CNPJ, EIN…), digits and letters only
  tax_id text check (tax_id ~ '^[0-9A-Za-z]{1,40}$'),
  country char(2) not null default 'BR' check (country ~ '^[A-Z]{2}$'),
  contact_name text check (length(contact_name) <= 160),
  email text check (length(email) <= 254),
  -- E.164
  phone text check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  whatsapp boolean not null default false,
  website text check (length(website) <= 300),
  -- days between sending an order and receiving it
  lead_time_days int not null default 7 check (lead_time_days between 0 and 365),
  payment_terms text check (length(payment_terms) <= 200),
  min_order_cents bigint check (min_order_cents >= 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  notes text check (length(notes) <= 2000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('suppliers');
select af_tenant_rls('suppliers');
create unique index suppliers_org_name on suppliers (organization_id, lower(name)) where deleted_at is null;
create index suppliers_org_list_idx on suppliers (organization_id, lower(name), id);

create table supplier_products (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  supplier_id uuid not null references suppliers (id),
  product_id uuid not null references products (id),
  supplier_sku text check (length(supplier_sku) <= 80),
  -- overrides the supplier's lead time for this product
  lead_time_days int check (lead_time_days between 0 and 365),
  -- last price paid for one sealed package (updated on every receipt, or set by hand)
  last_price_cents bigint check (last_price_cents >= 0),
  currency char(3) check (currency ~ '^[A-Z]{3}$'),
  last_priced_at timestamptz,
  preferred boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint supplier_products_price_currency check ((last_price_cents is null) = (currency is null))
);
select af_standard_table('supplier_products');
select af_tenant_rls('supplier_products');
create unique index supplier_products_pair on supplier_products (supplier_id, product_id) where deleted_at is null;
create unique index supplier_products_one_preferred on supplier_products (product_id) where preferred and deleted_at is null;
create index supplier_products_product_idx on supplier_products (product_id) where deleted_at is null;
create index supplier_products_org_idx on supplier_products (organization_id);

-- The clinical core already carries supplier references: they now point at suppliers. NOT VALID keeps
-- existing rows as they are and checks every new or changed row.
alter table products add constraint products_preferred_supplier_fk foreign key (preferred_supplier_id) references suppliers (id) not valid;
alter table stock_lots add constraint stock_lots_supplier_fk foreign key (supplier_id) references suppliers (id) not valid;
create index products_preferred_supplier_idx on products (preferred_supplier_id) where preferred_supplier_id is not null;
create index stock_lots_supplier_idx on stock_lots (supplier_id) where supplier_id is not null;
