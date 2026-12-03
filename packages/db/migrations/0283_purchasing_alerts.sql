-- 0283 · Build 2 Smart Stock & Purchase: stock alerts produced by the stock watch (worker job):
-- lots expiring within the unit's thresholds (each threshold once per lot), expired lots still in
-- stock (blocked for use), products below their minimum and — the hard safety rule — hyaluronidase
-- below its minimum in a unit that stocks fillers. Minimum alerts are episodes: they resolve when
-- the stock is restored and a new episode opens if it drops again. Urgent alerts escalate from the
-- named responsible person to everyone who manages alerts until someone acknowledges (law 10).

create table stock_alerts (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  kind text not null check (kind in ('expiring', 'expired', 'below_minimum', 'hyaluronidase_low')),
  severity text not null check (severity in ('info', 'attention', 'urgent')),
  -- what makes the alert unique: expiry:<lot>:<days>, expired:<lot>, min:<product>, hyaluronidase
  dedupe_key text not null check (length(dedupe_key) between 1 and 200),
  product_id uuid references products (id),
  lot_id uuid references stock_lots (id),
  threshold_days int check (threshold_days between 0 and 366),
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  opened_at timestamptz not null,
  acknowledged_at timestamptz,
  acknowledged_by uuid references users (id),
  acknowledge_note text check (length(acknowledge_note) <= 500),
  resolved_at timestamptz,
  resolution text check (resolution in ('stock_restored', 'lot_depleted', 'lot_removed', 'no_fillers', 'rule_removed', 'superseded')),
  -- 0: the responsible person was alerted; 1: everyone who manages alerts
  escalation_level int not null default 0 check (escalation_level between 0 and 10),
  last_notified_at timestamptz,
  next_escalation_at timestamptz,
  -- non-sensitive figures shown with the alert (quantities, minimum, expiry date)
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint stock_alerts_resolved check ((status = 'resolved') = (resolved_at is not null)),
  constraint stock_alerts_acknowledged check (status <> 'acknowledged' or acknowledged_at is not null)
);
select af_standard_table('stock_alerts');
select af_tenant_rls('stock_alerts');
-- Expiry alerts: once per lot and threshold, ever (re-running the watch never repeats them).
create unique index stock_alerts_expiry_once on stock_alerts (clinic_id, dedupe_key) where kind in ('expiring', 'expired') and deleted_at is null;
-- Minimum alerts: one open episode at a time.
create unique index stock_alerts_open_episode on stock_alerts (clinic_id, dedupe_key) where kind in ('below_minimum', 'hyaluronidase_low') and status <> 'resolved' and deleted_at is null;
create index stock_alerts_clinic_idx on stock_alerts (clinic_id, status, opened_at desc, id desc) where deleted_at is null;
create index stock_alerts_escalation_idx on stock_alerts (next_escalation_at) where status = 'open' and next_escalation_at is not null and deleted_at is null;
create index stock_alerts_lot_idx on stock_alerts (lot_id) where lot_id is not null;
create index stock_alerts_product_idx on stock_alerts (product_id) where product_id is not null;
create index stock_alerts_org_idx on stock_alerts (organization_id);
create index stock_alerts_acknowledged_by_idx on stock_alerts (acknowledged_by) where acknowledged_by is not null;
