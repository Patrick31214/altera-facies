-- 0282 · Build 2 Smart Stock & Purchase: reorder points and minimums per product and unit (optionally
-- per stock location), and each unit's stock settings: who is responsible for hyaluronidase (the
-- named person alerted first when it falls below its minimum), the escalation delay, the expiry
-- alert thresholds and the parameters of the purchase suggestion engine.

create table stock_reorder_rules (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  product_id uuid not null references products (id),
  -- null: the whole unit
  location_id uuid references stock_locations (id),
  -- below this the stock is "below minimum" (an alert)
  min_packages int not null default 0 check (min_packages between 0 and 100000),
  -- at or below this a purchase is suggested
  reorder_point_packages int not null default 0 check (reorder_point_packages between 0 and 100000),
  -- the level a purchase refills to (null: lead time + review period of consumption)
  target_packages int check (target_packages between 1 and 100000),
  preferred_supplier_id uuid references suppliers (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint stock_reorder_rules_order check (reorder_point_packages >= min_packages),
  constraint stock_reorder_rules_target check (target_packages is null or target_packages >= reorder_point_packages)
);
select af_standard_table('stock_reorder_rules');
select af_tenant_rls('stock_reorder_rules');
create unique index stock_reorder_rules_key on stock_reorder_rules (clinic_id, product_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid)) where deleted_at is null;
create index stock_reorder_rules_product_idx on stock_reorder_rules (product_id);
create index stock_reorder_rules_location_idx on stock_reorder_rules (location_id) where location_id is not null;
create index stock_reorder_rules_supplier_idx on stock_reorder_rules (preferred_supplier_id) where preferred_supplier_id is not null;
create index stock_reorder_rules_org_idx on stock_reorder_rules (organization_id);

create table stock_settings (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  -- the named person responsible for hyaluronidase (alerted first; then everyone who manages alerts)
  hyaluronidase_guardian_id uuid references users (id),
  -- minutes without acknowledgement before an urgent stock alert reaches everyone who manages alerts
  escalation_minutes int not null default 60 check (escalation_minutes between 5 and 1440),
  -- days before expiry at which a lot is flagged (each threshold alerts once per lot)
  expiry_alert_days int[] not null default '{90,60,30}' check (cardinality(expiry_alert_days) between 1 and 6 and 0 < all (expiry_alert_days) and 366 > all (expiry_alert_days)),
  -- consumption history used for the forecast
  forecast_window_days int not null default 90 check (forecast_window_days between 14 and 365),
  -- extra days of stock kept on top of the lead time
  safety_days int not null default 7 check (safety_days between 0 and 90),
  -- how many days of consumption one purchase should cover
  review_days int not null default 30 check (review_days between 7 and 180),
  -- lead time when neither the product's supplier nor the supplier says otherwise
  default_lead_time_days int not null default 7 check (default_lead_time_days between 0 and 365),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('stock_settings');
select af_tenant_rls('stock_settings');
create unique index stock_settings_clinic on stock_settings (clinic_id) where deleted_at is null;
create index stock_settings_org_idx on stock_settings (organization_id);
create index stock_settings_guardian_idx on stock_settings (hyaluronidase_guardian_id) where hyaluronidase_guardian_id is not null;
