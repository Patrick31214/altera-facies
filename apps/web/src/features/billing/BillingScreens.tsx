import { BRAND_NAME } from '@af/config/brand';
import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { InvoiceOverlay, PlansOverlay } from './BillingOverlays';
import { SubscriptionView } from './SubscriptionView';

/** Loads /assinatura (the organization's subscription and invoices). */
export async function SubscriptionScreen() {
  const api = await serverApi();
  const [status, invoices] = await Promise.all([load(api.GET('/org/billing/subscription')), load(api.GET('/org/billing/invoices', { params: { query: { limit: 25 } } }))]);
  if (!status) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('billing.title')} actions={<ClinicTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <SubscriptionView status={status} invoices={invoices} />;
}

export async function PlansOverlayLoader({ mode, referralCode }: { mode: 'intercepted' | 'page'; referralCode: string | null }) {
  const api = await serverApi();
  const [offers, status] = await Promise.all([load(api.GET('/org/billing/plans')), load(api.GET('/org/billing/subscription'))]);
  if (!offers) notFound();
  return <PlansOverlay mode={mode} offers={offers} current={status?.subscription ?? null} referralCode={referralCode} />;
}

export async function InvoiceOverlayLoader({ mode, invoiceId }: { mode: 'intercepted' | 'page'; invoiceId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) notFound();
  const api = await serverApi();
  const invoice = await load(api.GET('/org/billing/invoices/{invoiceId}', { params: { path: { invoiceId } } }));
  if (!invoice) notFound();
  return <InvoiceOverlay mode={mode} invoice={invoice} parentHref="/assinatura#faturas" issuer={BRAND_NAME} />;
}
