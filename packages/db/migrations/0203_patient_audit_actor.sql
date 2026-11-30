-- 0203 · Patients signed in to the portal act in their own realm: audit events record them as
-- actor type 'patient' (the portal account id is in the event's metadata).
alter table audit_events drop constraint audit_events_actor_type_check;
alter table audit_events add constraint audit_events_actor_type_check check (actor_type in ('user', 'founder', 'system', 'ai', 'patient'));
