-- 0161 · Network notifications outbox (Build 4). Notifications created outside an action (billing
-- and payment jobs, provider notifications, maintenance) have no after-commit hook: their inbox
-- rows are written in the caller's transaction together with one outbox row each, and a worker job
-- publishes them in realtime and queues their delivery once the transaction is committed. A rolled
-- back transaction leaves no outbox row, so nothing is announced that did not happen.
create table network_notification_outbox (
  id uuid primary key default af_uuidv7(),
  -- notifications (Build 2, 0200) is created after this migration on a fresh database: no foreign key.
  notification_id uuid not null,
  user_id uuid not null references users (id),
  dispatched_at timestamptz,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('network_notification_outbox');
create unique index network_notification_outbox_notification_key on network_notification_outbox (notification_id);
create index network_notification_outbox_pending_idx on network_notification_outbox (created_at, id) where dispatched_at is null and deleted_at is null;
create index network_notification_outbox_user_idx on network_notification_outbox (user_id);
