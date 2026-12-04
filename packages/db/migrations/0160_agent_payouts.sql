-- 0160 · Sales-agent payouts (Build 4): where an agent's commissions are paid. An agent registers
-- (or the Founder's team manages) the legal name, the tax ID and a Pix key, or connects a Stripe
-- account abroad. Identifiers are encrypted per field (blind index on the tax ID). Payouts to
-- agents are `payment_payouts` rows with their own beneficiary type, so they never touch the
-- partner program's ledger; their commissions return to the balance when a payout is rejected,
-- fails or is canceled (sales_payout_items only count payouts that are still alive).

alter table sales_agents
  add column payout_country_code char(2) check (payout_country_code ~ '^[A-Z]{2}$'),
  add column legal_name text check (length(legal_name) <= 200),
  add column tax_id_type text check (tax_id_type ~ '^[a-z]{2}\.[a-z0-9_]+$'),
  add column tax_id_ciphertext text,
  add column tax_id_bidx bytea,
  add column pix_key_type text check (pix_key_type in ('cpf', 'cnpj', 'email', 'phone', 'random')),
  add column pix_key_ciphertext text,
  add column pix_key_hint text check (length(pix_key_hint) <= 40),
  add column payout_account_id uuid references payment_accounts (id),
  add column payout_updated_at timestamptz,
  add column payout_updated_by uuid references users (id),
  add constraint sales_agents_tax_shape check ((tax_id_ciphertext is null) = (tax_id_type is null)),
  add constraint sales_agents_pix_shape check ((pix_key_ciphertext is null) = (pix_key_type is null));
create index sales_agents_tax_bidx_idx on sales_agents (tax_id_bidx) where tax_id_bidx is not null;
create index sales_agents_payout_account_idx on sales_agents (payout_account_id) where payout_account_id is not null;
create index sales_agents_payout_updated_by_idx on sales_agents (payout_updated_by) where payout_updated_by is not null;

-- Stripe connected accounts of agents (payouts abroad).
alter table payment_accounts drop constraint payment_accounts_owner_type_check;
alter table payment_accounts add constraint payment_accounts_owner_type_check check (owner_type in ('organization', 'partner', 'sales_agent'));
alter table payment_accounts drop constraint payment_accounts_owner_shape;
alter table payment_accounts add constraint payment_accounts_owner_shape check (
  (owner_type = 'organization' and organization_id is not null) or (owner_type in ('partner', 'sales_agent') and owner_user_id is not null));
-- A person can be both a partner and an agent: one account per role and provider.
drop index payment_accounts_partner_provider_key;
create unique index payment_accounts_partner_provider_key on payment_accounts (owner_type, owner_user_id, provider)
  where deleted_at is null and owner_user_id is not null and status <> 'disconnected';

-- Payouts to agents.
alter table payment_payouts drop constraint payment_payouts_beneficiary_type_check;
alter table payment_payouts add constraint payment_payouts_beneficiary_type_check check (beneficiary_type in ('partner', 'sales_agent', 'organization'));
alter table payment_payouts drop constraint payment_payouts_beneficiary;
alter table payment_payouts add constraint payment_payouts_beneficiary check (
  (beneficiary_type in ('partner', 'sales_agent') and beneficiary_user_id is not null) or (beneficiary_type = 'organization' and organization_id is not null));
create index payment_payouts_network_status_idx on payment_payouts (beneficiary_type, status, updated_at) where direction = 'outgoing';

-- Payouts already created for agents before this migration were stored with the partner type.
update payment_payouts p set beneficiary_type = 'sales_agent'
  where p.beneficiary_type = 'partner' and exists (select 1 from sales_payout_items i where i.payout_id = p.id);
