# Payments layer (Build 4, hand-off "payments")

One provider-agnostic layer for every money movement: patients paying clinics, the platform charging
clinics' subscriptions, and payouts to partners, affiliates and agents. Card data never touches our
servers: card payments always go through the provider's hosted checkout; we store provider references only.

## Providers

| Provider | Countries | Purposes | Clinic onboarding |
|---|---|---|---|
| Stripe | ~45 Stripe countries (incl. BR, PT, MX, US, EU) | subscriptions (Billing), clinic accounts (Connect Express), payouts (transfers) | hosted KYC (account links) |
| Asaas | BR | subscriptions, clinic sub-accounts with split, Pix payouts (transfers) | sub-account + document upload links |
| Pagar.me (v5) | BR | clinic recipients with split | recipient + KYC link |
| Mercado Pago | AR, BR, CL, CO, MX, PE, UY | clinic sellers | OAuth (seller authorizes the platform app) |

The catalog is `packages/core/src/payments/catalog.ts`. The Founder chooses, per country and purpose,
which providers are used and in which order (Países section, `country_settings`).

Credentials come only from the environment (`STRIPE_*`, `ASAAS_*`, `PAGARME_*`, `MERCADOPAGO_*`, see
`apps/api/.env.example`). Per-clinic credentials (Asaas sub-account key, Mercado Pago OAuth tokens) are
stored encrypted (`payment_accounts.credentials_ciphertext`) and destroyed when the account is disconnected.

## Code

- `packages/core/src/payments/types.ts` — the `PaymentGateway` interface and normalized events.
- `stripe.ts`, `asaas.ts`, `pagarme.ts`, `mercadopago.ts` — the adapters (HTTP through an injected fetch).
- `router.ts` — `PaymentsRouter` (behind `services.payments`), configured with `paymentsConfigFromEnv`.
- `service.ts` — webhook inbox, event application, reconciliation, account sync, payouts, listeners.
- `packages/core/src/domain/payments.ts` — the actions (`payments.*`, `platform.payment.*`, `public.payment_link.*`).

## Using it from another module (Build 2: Beauty Plans)

Create a charge on the clinic's receiving account (the patient pays the clinic directly):

```
POST /v1/org/payments/charges            (X-Org-Id, optional X-Clinic-Id; permission payments.charge.create)
{
  "amountCents": 150000,
  "description": "Beauty Plan · etapa 1",
  "payer": { "partyType": "patient", "partyId": "<patient id>", "name": "Ana Souza",
             "email": "ana@example.com", "taxId": { "type": "br.cpf", "value": "529.982.247-25" },
             "phone": "+5511912345678" },
  "methods": ["pix", "boleto", "card"],      // optional: intersected with the country and the provider
  "maxInstallments": 6,                       // optional: capped by the country and the provider
  "expiresInDays": 7,
  "sourceType": "beauty_plan", "sourceId": "<plan id>",
  "idempotencyKey": "beauty-plan-step:<step id>"
}
```

The response is a `Money`-consistent charge with `paymentUrl` (our public page `/pagar/{token}`, share it
with the patient), the provider's `checkoutUrl`, and Pix/boleto data when available. In code, react to
payment status changes inside the same transaction:

```ts
import { onChargeStatus } from '@af/core';
onChargeStatus('beauty_plan', async (tx, services, { charge, previousStatus }) => {
  if (charge.status === 'paid') { /* mark the plan step as paid */ }
});
```

Other actions: `payments.charge.list` (filters `sourceType`, `sourceId`, `payerPartyId`), `payments.charge.get`,
`payments.charge.cancel`, `payments.charge.refund` (step-up), `payments.charge.refresh`, `payments.dispute.*`,
`payments.payout.list`; receiving accounts: `payments.account.*`.

## Webhooks

`POST /v1/webhooks/payments/{stripe|asaas|pagarme|mercadopago}` — the raw body is verified
(Stripe-Signature HMAC with a 5-minute tolerance and both endpoint secrets; Asaas access token;
Pagar.me X-Hub-Signature; Mercado Pago x-signature manifest with timestamp), stored once per provider
event id with an encrypted payload, and applied by the worker (`payments.event_process`). Pagar.me and
Mercado Pago notifications are always confirmed by re-reading the charge at the provider. Events that
arrive before our own record are retried (`payments.events_retry`); the Founder can replay any event.

## Jobs

| Job | When | What |
|---|---|---|
| `payments.event_process` | per notification | applies one stored event |
| `payments.events_retry` | every 5 min | retries failed/unapplied events |
| `payments.reconcile` | every 15 min | compares open charges with the providers; expires stale ones |
| `payments.accounts_sync` | hourly | syncs receiving-account verification; refreshes expiring OAuth tokens |
| `payments.payout_send` | per approved payout | sends a payout (Pix via Asaas, Stripe transfers abroad) |

## Tests

Provider responses are simulated in `packages/core/test/fake-providers.ts` with the documented request
and response shapes; no test calls a provider. Webhook deliveries are signed exactly as each provider does.
