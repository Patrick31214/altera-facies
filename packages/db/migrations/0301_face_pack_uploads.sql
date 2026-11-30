-- 0301 · Build 3B · resumable uploads of licensed packs by the Founder (platform files, up to 1 GB): the pack
-- row exists from the first part; its bytes are assembled, hashed and envelope-encrypted when it completes.
alter table face_packs drop constraint face_packs_status_check;
alter table face_packs add constraint face_packs_status_check
  check (status in ('uploading', 'uploaded', 'verifying', 'verified', 'rejected', 'installing', 'installed', 'failed', 'retired'));
alter table face_packs alter column storage_ref drop not null;
alter table face_packs alter column sha256 drop not null;
alter table face_packs
  add column upload_part_size integer check (upload_part_size is null or upload_part_size > 0),
  add column upload_part_count integer check (upload_part_count is null or upload_part_count between 1 and 10000),
  -- [{"partNumber": n, "sha256": "…", "byteSize": n}] (parts staged in object storage under staging_prefix)
  add column upload_parts jsonb not null default '[]'::jsonb check (jsonb_typeof(upload_parts) = 'array'),
  add column staging_prefix text,
  add column upload_expires_at timestamptz;
alter table face_packs add constraint face_packs_stored
  check (status = 'uploading' or (status = 'failed' and storage_ref is null) or (storage_ref is not null and sha256 is not null));
create index face_packs_uploading_idx on face_packs (upload_expires_at) where status = 'uploading';
