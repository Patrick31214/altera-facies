import type { PaymentGateway } from '../payments/types';

/**
 * Payment-provider adapter. Billing (charging cards/Pix, invoices, dunning) connects through
 * this interface in a later build; until a provider is configured, the platform runs with
 * `NotConnectedPaymentProvider` and the Founder console shows the "not connected" state.
 * Subscriptions, prices, promotions and entitlements work regardless of the provider.
 */
export interface PaymentProviderStatus {
  readonly connected: boolean;
  readonly provider: string | null;
  readonly capabilities: readonly ('pix' | 'card' | 'boleto' | 'invoices' | 'webhooks')[];
  readonly checkedAt: string;
}

export interface ChargeRequest {
  readonly organizationId: string;
  readonly subscriptionId: string;
  readonly amountCents: number;
  /** ISO 4217 (Build 4: every currency). */
  readonly currency: string;
  readonly description: string;
  readonly idempotencyKey: string;
}

export interface PaymentProvider {
  readonly id: string;
  /** Build 4: the provider adapters of the payments layer (see packages/core/src/payments). */
  gateway?(id: string): PaymentGateway | null;
  status(): Promise<PaymentProviderStatus>;
  /** Starts a charge; returns the provider reference. */
  charge(request: ChargeRequest): Promise<{ providerRef: string }>;
}

export class NotConnectedPaymentProvider implements PaymentProvider {
  readonly id = 'none';
  status(): Promise<PaymentProviderStatus> {
    return Promise.resolve({ connected: false, provider: null, capabilities: [], checkedAt: new Date().toISOString() });
  }
  charge(): Promise<{ providerRef: string }> {
    return Promise.reject(new Error('payment_provider_not_connected'));
  }
}
