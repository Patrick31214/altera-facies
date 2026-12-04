-- Build 2 · every foreign key has an index whose leading columns match (lookups and the parent's
-- soft-delete checks stay index scans at millions of rows).
create index anamnesis_form_versions_published_by_idx on anamnesis_form_versions (published_by) where published_by is not null;
create index anamnesis_responses_clinic_idx on anamnesis_responses (clinic_id);
create index anamnesis_responses_completed_by_idx on anamnesis_responses (completed_by) where completed_by is not null;
create index anamnesis_responses_form_idx on anamnesis_responses (form_id);
create index role_template_offers_organization_idx on role_template_offers (organization_id);
create index role_template_offers_permission_key_idx on role_template_offers (permission_key);
