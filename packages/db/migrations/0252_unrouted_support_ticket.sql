-- Build 2 · a message on the platform's WhatsApp number that is a clinic asking the platform for help
-- becomes a support ticket (automatically when it comes from a clinic's registered phone, or when a
-- platform person converts it). The unrouted row keeps which ticket it became.
alter table whatsapp_unrouted_messages add column support_ticket_id uuid;
create index whatsapp_unrouted_messages_support_ticket_idx on whatsapp_unrouted_messages (support_ticket_id) where support_ticket_id is not null;
