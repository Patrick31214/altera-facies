import type { ChargeRequest, PaymentProvider, PaymentProviderStatus } from '../billing/provider';
import { AppError } from '../errors';
import { AsaasGateway, type AsaasConfig } from './asaas';
import { PROVIDER_IDS, isProviderId, type ProviderId } from './catalog';
import type { FetchLike } from './http';
import { MercadoPagoGateway, type MercadoPagoConfig } from './mercadopago';
import { PagarmeGateway, type PagarmeConfig } from './pagarme';
import { StripeGateway, type StripeConfig } from './stripe';
import type { PaymentGateway } from './types';

export interface PaymentsConfig {
  readonly stripe?: StripeConfig | null;
  readonly asaas?: AsaasConfig | null;
  readonly pagarme?: PagarmeConfig | null;
  readonly mercadopago?: MercadoPagoConfig | null;
  /** Public base URL of the API, for provider notifications ("https://app.example.com"). */
  readonly publicUrl: string;
}

/**
 * The payments layer as the platform sees it: one gateway per provider, credentials only from the
 * environment. It implements the foundation's PaymentProvider (status for the Founder console);
 * `gateway(id)` gives the provider adapters to the payments domain.
 */
export class PaymentsRouter implements PaymentProvider {
  readonly id = 'router';
  private readonly gateways: Map<ProviderId, PaymentGateway>;

  constructor(
    readonly config: PaymentsConfig,
    fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {
    this.gateways = new Map<ProviderId, PaymentGateway>([
      ['stripe', new StripeGateway(config.stripe ?? null, fetchFn)],
      ['asaas', new AsaasGateway(config.asaas ? { ...config.asaas, webhookUrl: config.asaas.webhookUrl ?? `${config.publicUrl}/v1/webhooks/payments/asaas` } : null, fetchFn)],
      ['pagarme', new PagarmeGateway(config.pagarme ?? null, fetchFn)],
      ['mercadopago', new MercadoPagoGateway(config.mercadopago ?? null, fetchFn)],
    ]);
  }

  gateway(id: string): PaymentGateway | null {
    return isProviderId(id) ? (this.gateways.get(id) ?? null) : null;
  }

  /** The gateway, which must have its credentials configured. */
  require(id: string): PaymentGateway {
    const g = this.gateway(id);
    if (!g?.configured()) throw new AppError('payment_provider_not_connected', { details: { provider: id } });
    return g;
  }

  configuredProviders(): ProviderId[] {
    return PROVIDER_IDS.filter((id) => this.gateways.get(id)?.configured());
  }

  notificationUrl(provider: ProviderId): string {
    return `${this.config.publicUrl}/v1/webhooks/payments/${provider}`;
  }

  status(): Promise<PaymentProviderStatus> {
    const configured = this.configuredProviders();
    const caps = new Set<PaymentProviderStatus['capabilities'][number]>();
    if (configured.length) caps.add('webhooks').add('invoices').add('card');
    if (configured.some((p) => p === 'asaas' || p === 'pagarme' || p === 'mercadopago' || p === 'stripe')) caps.add('pix').add('boleto');
    return Promise.resolve({ connected: configured.length > 0, provider: configured.length ? configured.join(',') : null, capabilities: [...caps], checkedAt: new Date().toISOString() });
  }

  /** The foundation's single-charge entry point is not used: charges go through the payments domain. */
  charge(_request: ChargeRequest): Promise<{ providerRef: string }> {
    return Promise.reject(new AppError('unsupported', { details: { use: 'payments.charge.create' } }));
  }
}

/** Reads provider credentials from the environment (never from the database or git). */
export function paymentsConfigFromEnv(env: Readonly<Record<string, string | undefined>>): PaymentsConfig {
  const v = (k: string) => {
    const s = env[k]?.trim();
    return s ? s : null;
  };
  return {
    publicUrl: (v('PAYMENTS_PUBLIC_URL') ?? v('PUBLIC_APP_URL') ?? 'http://localhost:3000').replace(/\/+$/, ''),
    stripe:
      v('STRIPE_SECRET_KEY') && v('STRIPE_WEBHOOK_SECRET')
        ? { secretKey: v('STRIPE_SECRET_KEY')!, webhookSecret: v('STRIPE_WEBHOOK_SECRET')!, connectWebhookSecret: v('STRIPE_CONNECT_WEBHOOK_SECRET') }
        : null,
    asaas:
      v('ASAAS_API_KEY') && v('ASAAS_WEBHOOK_TOKEN')
        ? { apiKey: v('ASAAS_API_KEY')!, webhookToken: v('ASAAS_WEBHOOK_TOKEN')!, environment: v('ASAAS_ENVIRONMENT') === 'production' ? 'production' : 'sandbox' }
        : null,
    pagarme: v('PAGARME_SECRET_KEY') ? { secretKey: v('PAGARME_SECRET_KEY')!, webhookSecret: v('PAGARME_WEBHOOK_SECRET'), platformRecipientId: v('PAGARME_PLATFORM_RECIPIENT_ID') } : null,
    mercadopago:
      v('MERCADOPAGO_CLIENT_ID') && v('MERCADOPAGO_CLIENT_SECRET') && v('MERCADOPAGO_WEBHOOK_SECRET')
        ? { clientId: v('MERCADOPAGO_CLIENT_ID')!, clientSecret: v('MERCADOPAGO_CLIENT_SECRET')!, webhookSecret: v('MERCADOPAGO_WEBHOOK_SECRET')! }
        : null,
  };
}

/** The router behind `services.payments`, when the foundation's provider is the not-connected one. */
export function paymentsRouterOf(provider: PaymentProvider): PaymentsRouter | null {
  return provider instanceof PaymentsRouter ? provider : null;
}
