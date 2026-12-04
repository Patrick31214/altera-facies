-- 0310 · Build 3B · every face processing of a patient records the consent it relied on (LGPD, law 17).
-- Face AI and Photo AI find the face's landmarks (biometric data) exactly like a 3D reconstruction does, so they need
-- the patient's consent for face capture and keep its id. From now on a patient's reconstruction or analysis
-- cannot be stored without it.
--
-- Existing rows are never deleted or rewritten with a consent they did not have: each one is linked to the
-- face-capture consent that was in force when it was created, if there was one; the rows left without one keep
-- `consent_id` null and are marked `consent_legacy` (created before this rule). The application never sets that
-- mark (a trigger refuses it), so the rule holds for every new row while old rows stay readable, restorable and
-- soft-deletable.

-- ── Face AI / Photo AI analyses ───────────────────────────────────────────────────────────────────
alter table face_analyses
  add column consent_id uuid references patient_consents (id),
  add column consent_legacy boolean not null default false;

update face_analyses a set consent_id = (
  select c.id from patient_consents c
  where c.organization_id = a.organization_id and c.patient_id = a.patient_id and c.purpose = 'face_capture'
    and c.deleted_at is null and c.granted_at <= a.created_at and (c.revoked_at is null or c.revoked_at > a.created_at)
  order by c.granted_at desc limit 1)
where a.consent_id is null;
update face_analyses set consent_legacy = true where consent_id is null;

alter table face_analyses add constraint face_analyses_consent check (consent_id is not null or consent_legacy);
create index face_analyses_consent_idx on face_analyses (consent_id) where consent_id is not null;

-- ── Reconstructions of patients (photos or TrueDepth scans) ──────────────────────────────────────
alter table face_reconstructions add column consent_legacy boolean not null default false;

update face_reconstructions r set consent_id = (
  select c.id from patient_consents c
  where c.organization_id = r.organization_id and c.patient_id = r.patient_id and c.purpose = 'face_capture'
    and c.deleted_at is null and c.granted_at <= r.created_at and (c.revoked_at is null or c.revoked_at > r.created_at)
  order by c.granted_at desc limit 1)
where r.consent_id is null and r.patient_id is not null and r.source in ('patient_scan', 'patient_photos');
update face_reconstructions set consent_legacy = true
where consent_id is null and source in ('patient_scan', 'patient_photos');

alter table face_reconstructions add constraint face_reconstructions_consent
  check (source not in ('patient_scan', 'patient_photos') or consent_id is not null or consent_legacy);

-- ── The legacy mark belongs to the rows above only ───────────────────────────────────────────────
create or replace function af_face_consent_legacy_guard() returns trigger
language plpgsql as $$
begin
  if new.consent_legacy and (tg_op = 'INSERT' or not old.consent_legacy) then
    raise exception 'consent_legacy marks rows created before migration 0310 only'
      using errcode = 'check_violation', constraint = tg_table_name || '_consent';
  end if;
  return new;
end;
$$;

create trigger face_analyses_consent_legacy before insert or update of consent_legacy on face_analyses
  for each row execute function af_face_consent_legacy_guard();
create trigger face_reconstructions_consent_legacy before insert or update of consent_legacy on face_reconstructions
  for each row execute function af_face_consent_legacy_guard();
