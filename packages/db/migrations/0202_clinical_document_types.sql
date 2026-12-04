-- 0202 · Patient documents use the "countries" tax-ID type ids ("br.cpf", "pt.nif", "xx.tax_id")
-- next to identity documents ("passport", "national_id", "br.rg").
alter table patient_documents drop constraint patient_documents_type_check;
alter table patient_documents add constraint patient_documents_type_check check (type ~ '^([a-z]{2}\.)?[a-z][a-z0-9_]*$');
