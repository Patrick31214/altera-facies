-- 0230 · Build 2 Documents and e-signature: the organization's document templates (consent terms
-- per procedure, image-use authorization, treatment terms…; versioned: a published version never
-- changes), the documents issued for patients (content frozen at issuance, rendered as PDF/A-2b,
-- stored envelope-encrypted, SHA-256 recorded), the patients' signing requests (advanced electronic
-- signature with a one-time code, with evidence), the signatures applied (the platform seal over the
-- patient's evidence, professionals' ICP-Brasil signatures through a PSC) and the PSC sessions.

create table document_templates (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- the built-in template it was installed from (null for the organization's own templates)
  template_key text check (template_key ~ '^[a-z][a-z0-9_]*$'),
  name text not null check (length(name) between 2 and 160),
  kind text not null check (kind in ('consent', 'image_use', 'treatment', 'post_care', 'contract', 'other')),
  description text check (length(description) <= 500),
  -- consent purposes the patient grants by signing (patient_consents rows linked to the document)
  consent_purposes text[] not null default '{}',
  requires_patient_signature boolean not null default true,
  requires_professional_signature boolean not null default false,
  published_version_id uuid,
  latest_version_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint document_templates_signer check (requires_patient_signature or requires_professional_signature or kind = 'other')
);
select af_standard_table('document_templates');
select af_tenant_rls('document_templates');
create index document_templates_org_idx on document_templates (organization_id, name, id) where deleted_at is null;
create unique index document_templates_builtin on document_templates (organization_id, template_key) where template_key is not null and deleted_at is null;

create table document_template_versions (
  id uuid primary key default af_uuidv7(),
  template_id uuid not null references document_templates (id),
  organization_id uuid not null references organizations (id),
  number int not null check (number >= 1),
  status text not null default 'draft' check (status in ('draft', 'published', 'superseded', 'discarded')),
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  title text not null check (length(title) between 2 and 200),
  -- [{kind: heading|paragraph|bullets, text?, items?}] with {{variable}} placeholders
  blocks jsonb not null check (jsonb_typeof(blocks) = 'array'),
  content_hash char(64) not null check (content_hash ~ '^[0-9a-f]{64}$'),
  published_at timestamptz,
  published_by uuid references users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint document_template_versions_published check ((status in ('published', 'superseded')) = (published_at is not null))
);
select af_standard_table('document_template_versions');
select af_tenant_rls('document_template_versions');
create unique index document_template_versions_number on document_template_versions (template_id, number);
create index document_template_versions_org_idx on document_template_versions (organization_id);
create index document_template_versions_published_by_idx on document_template_versions (published_by) where published_by is not null;

-- A published version is frozen: only its status may move on (published → superseded).
create or replace function af_protect_published_document_template() returns trigger
language plpgsql as $$
begin
  if old.status in ('published', 'superseded') and (
    new.blocks is distinct from old.blocks or new.title is distinct from old.title
    or new.content_hash is distinct from old.content_hash or new.locale is distinct from old.locale
    or new.number is distinct from old.number or new.template_id is distinct from old.template_id
    or new.published_at is distinct from old.published_at
  ) then
    raise exception 'a published document template version never changes' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger af_protect_published before update on document_template_versions for each row execute function af_protect_published_document_template();

-- Which procedures a template is offered for (a procedure may need several documents).
create table document_template_procedures (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  template_id uuid not null references document_templates (id),
  procedure_id uuid not null references procedures (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('document_template_procedures');
select af_tenant_rls('document_template_procedures');
create unique index document_template_procedures_unique on document_template_procedures (template_id, procedure_id) where deleted_at is null;
create index document_template_procedures_procedure_idx on document_template_procedures (procedure_id) where deleted_at is null;
create index document_template_procedures_org_idx on document_template_procedures (organization_id);

create table documents (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  patient_id uuid not null references patients (id),
  template_id uuid references document_templates (id),
  template_version_id uuid references document_template_versions (id),
  procedure_id uuid references procedures (id),
  session_id uuid references treatment_sessions (id),
  -- a clinical record signed with ICP-Brasil (rendered as a document)
  record_id uuid references clinical_records (id),
  record_content_hash char(64) check (record_content_hash ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('consent', 'image_use', 'treatment', 'post_care', 'contract', 'other', 'clinical_record')),
  title text not null check (length(title) between 2 and 200),
  locale text not null default 'pt-BR' check (locale in ('pt-BR', 'en', 'es')),
  -- the frozen content (facts, blocks with the variables filled in), sealed with the field key
  content_ciphertext text not null,
  consent_purposes text[] not null default '{}',
  requires_patient_signature boolean not null,
  requires_professional_signature boolean not null,
  -- who is expected to sign as the professional (null: any professional allowed to sign)
  professional_id uuid references users (id),
  status text not null default 'issued' check (status in ('issued', 'partially_signed', 'signed')),
  original_object_id uuid not null references stored_objects (id),
  original_sha256 char(64) not null check (original_sha256 ~ '^[0-9a-f]{64}$'),
  current_object_id uuid not null references stored_objects (id),
  current_sha256 char(64) not null check (current_sha256 ~ '^[0-9a-f]{64}$'),
  page_count int not null check (page_count >= 1),
  issued_at timestamptz not null,
  issued_by uuid references users (id),
  patient_signed_at timestamptz,
  professional_signed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('documents');
select af_tenant_rls('documents');
create index documents_patient_idx on documents (patient_id, issued_at desc, id desc) where deleted_at is null;
create index documents_org_idx on documents (organization_id, issued_at desc, id desc);
create index documents_clinic_idx on documents (clinic_id) where clinic_id is not null;
create index documents_template_version_idx on documents (template_version_id) where template_version_id is not null;
create index documents_template_idx on documents (template_id) where template_id is not null;
create index documents_procedure_idx on documents (procedure_id) where procedure_id is not null;
create index documents_session_idx on documents (session_id) where session_id is not null;
create index documents_record_idx on documents (record_id) where record_id is not null;
create index documents_professional_idx on documents (professional_id) where professional_id is not null;
create index documents_issued_by_idx on documents (issued_by) where issued_by is not null;
create index documents_original_object_idx on documents (original_object_id);
create index documents_current_object_idx on documents (current_object_id);

-- The frozen content and the original file never change once issued.
create or replace function af_protect_issued_document() returns trigger
language plpgsql as $$
begin
  if new.content_ciphertext is distinct from old.content_ciphertext or new.original_object_id is distinct from old.original_object_id
     or new.original_sha256 is distinct from old.original_sha256 or new.patient_id is distinct from old.patient_id
     or new.template_version_id is distinct from old.template_version_id or new.issued_at is distinct from old.issued_at
     or new.record_content_hash is distinct from old.record_content_hash then
    raise exception 'an issued document never changes: issue a new one' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger af_protect_issued before update on documents for each row execute function af_protect_issued_document();

-- A patient's signing request: an unguessable link (only its hash is stored) and one-time codes.
create table document_signing_requests (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  document_id uuid not null references documents (id),
  patient_id uuid not null references patients (id),
  channel text not null check (channel in ('whatsapp', 'email')),
  token_hash bytea not null,
  status text not null default 'pending' check (status in ('pending', 'signed', 'cancelled', 'expired', 'locked')),
  expires_at timestamptz not null,
  sent_by uuid references users (id),
  sent_at timestamptz not null,
  -- the channel the link actually went through (the messenger may fall back)
  delivery_channel text check (delivery_channel in ('whatsapp', 'email', 'portal')),
  opened_at timestamptz,
  -- the current one-time code (hash only), where it went and how often it was tried
  code_hash bytea,
  code_expires_at timestamptz,
  code_sent_at timestamptz,
  code_channel text check (code_channel in ('whatsapp', 'email', 'portal')),
  code_destination_hint text,
  code_attempts int not null default 0 check (code_attempts >= 0),
  codes_sent int not null default 0 check (codes_sent >= 0),
  failed_attempts int not null default 0 check (failed_attempts >= 0),
  -- a verified code unlocks reading the document for a short while (hash of the access key only)
  code_verified_at timestamptz,
  access_key_hash bytea,
  access_expires_at timestamptz,
  signed_at timestamptz,
  evidence_id uuid,
  cancelled_at timestamptz,
  cancelled_by uuid references users (id),
  cancellation_reason text check (length(cancellation_reason) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('document_signing_requests');
select af_tenant_rls('document_signing_requests');
create unique index document_signing_requests_token on document_signing_requests (token_hash);
create unique index document_signing_requests_one_pending on document_signing_requests (document_id) where status = 'pending' and deleted_at is null;
create index document_signing_requests_document_idx on document_signing_requests (document_id, created_at desc);
create index document_signing_requests_patient_idx on document_signing_requests (patient_id);
create index document_signing_requests_org_idx on document_signing_requests (organization_id);
create index document_signing_requests_clinic_idx on document_signing_requests (clinic_id) where clinic_id is not null;
create index document_signing_requests_due_idx on document_signing_requests (expires_at) where status = 'pending';
create index document_signing_requests_sent_by_idx on document_signing_requests (sent_by) where sent_by is not null;
create index document_signing_requests_cancelled_by_idx on document_signing_requests (cancelled_by) where cancelled_by is not null;

-- The evidence of a patient's advanced electronic signature (sealed; never changes).
create table document_evidence (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  document_id uuid not null references documents (id),
  request_id uuid not null references document_signing_requests (id),
  kind text not null check (kind in ('patient_otp')),
  evidence_ciphertext text not null,
  evidence_sha256 char(64) not null check (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('document_evidence');
select af_tenant_rls('document_evidence');
create unique index document_evidence_request on document_evidence (request_id);
create index document_evidence_document_idx on document_evidence (document_id);
create index document_evidence_org_idx on document_evidence (organization_id);

-- Every signature applied to a document's file (the patient's seal, professionals' ICP-Brasil).
create table document_signatures (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  document_id uuid not null references documents (id),
  kind text not null check (kind in ('patient_seal', 'professional_icp')),
  signer_user_id uuid references users (id),
  signer_name text not null,
  signer_cpf_hint text,
  certificate_subject text not null,
  certificate_issuer text not null,
  certificate_serial text not null,
  certificate_sha256 char(64) not null check (certificate_sha256 ~ '^[0-9a-f]{64}$'),
  certificate_not_after timestamptz not null,
  chain_trust text not null check (chain_trust in ('anchor', 'shape', 'platform')),
  psc_id text,
  evidence_id uuid references document_evidence (id),
  input_sha256 char(64) not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  output_sha256 char(64) not null check (output_sha256 ~ '^[0-9a-f]{64}$'),
  output_object_id uuid not null references stored_objects (id),
  signed_at timestamptz not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('document_signatures');
select af_tenant_rls('document_signatures');
create index document_signatures_document_idx on document_signatures (document_id, signed_at);
create index document_signatures_org_idx on document_signatures (organization_id);
create index document_signatures_signer_idx on document_signatures (signer_user_id) where signer_user_id is not null;
create index document_signatures_evidence_idx on document_signatures (evidence_id) where evidence_id is not null;
create index document_signatures_object_idx on document_signatures (output_object_id);

-- Evidence and signatures are records of fact: their content never changes.
create or replace function af_protect_document_fact() returns trigger
language plpgsql as $$
begin
  if (to_jsonb(new) - array['updated_at', 'updated_by', 'deleted_at', 'deleted_by', 'deletion_reason'])
     is distinct from (to_jsonb(old) - array['updated_at', 'updated_by', 'deleted_at', 'deleted_by', 'deletion_reason']) then
    raise exception '% records never change', tg_table_name using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger af_protect_fact before update on document_evidence for each row execute function af_protect_document_fact();
create trigger af_protect_fact before update on document_signatures for each row execute function af_protect_document_fact();

-- A professional's signature at a PSC (OAuth 2 authorization code with PKCE): one per attempt.
create table document_icp_sessions (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid references clinics (id),
  document_id uuid not null references documents (id),
  user_id uuid not null references users (id),
  psc_id text not null check (psc_id ~ '^[a-z][a-z0-9_]*$'),
  state_hash bytea not null,
  -- the PKCE verifier (a secret: cleared as soon as the session ends)
  code_verifier_ciphertext text,
  status text not null default 'pending' check (status in ('pending', 'completed', 'failed', 'expired')),
  expires_at timestamptz not null,
  failure_reason text,
  signature_id uuid references document_signatures (id),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint document_icp_sessions_secret check (status = 'pending' or code_verifier_ciphertext is null)
);
select af_standard_table('document_icp_sessions');
select af_tenant_rls('document_icp_sessions');
create unique index document_icp_sessions_state on document_icp_sessions (state_hash);
create index document_icp_sessions_document_idx on document_icp_sessions (document_id, created_at desc);
create index document_icp_sessions_user_idx on document_icp_sessions (user_id, created_at desc);
create index document_icp_sessions_org_idx on document_icp_sessions (organization_id);
create index document_icp_sessions_clinic_idx on document_icp_sessions (clinic_id) where clinic_id is not null;
create index document_icp_sessions_signature_idx on document_icp_sessions (signature_id) where signature_id is not null;
create index document_icp_sessions_due_idx on document_icp_sessions (expires_at) where status = 'pending';

-- Consents granted by signing a document point at it.
create index patient_consents_document_idx on patient_consents (document_id) where document_id is not null;
