import { BRAND_NAME } from '@af/config/brand';
import { EmptyState, TopBar } from '@af/ui';
import { notFound } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { DunningOverlay, FounderBillingView, FounderInvoiceOverlay, type BillingTab } from './FounderBillingView';

export function billingTabOf(v: string | string[] | undefined): BillingTab {
  const s = Array.isArray(v) ? v[0] : v;
  return s === 'regras' || s === 'pagamentos' ? s : 'faturas';
}

/** Loads /founder/cobranca. */
export async function FounderBillingScreen({ tab = 'faturas', overdue = false }: { tab?: BillingTab; overdue?: boolean }) {
  const api = await serverApi();
  const [invoices, dunning, payments, events] = await Promise.all([
    load(api.GET('/founder/invoices', { params: { query: { limit: 50, ...(overdue ? { overdue: true } : {}) } } })),
    load(api.GET('/founder/billing/dunning')),
    load(api.GET('/founder/payments')),
    load(api.GET('/founder/payments/events', { params: { query: { limit: 50 } } })),
  ]);
  if (!invoices || !dunning) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('fbilling.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <FounderBillingView tab={tab} invoices={invoices} dunning={dunning} payments={payments} events={events} overdueOnly={overdue} />;
}

export async function DunningOverlayLoader({ mode, country }: { mode: 'intercepted' | 'page'; country: string }) {
  const api = await serverApi();
  const dunning = await load(api.GET('/founder/billing/dunning'));
  if (!dunning) notFound();
  if (country === 'novo') return <DunningOverlay mode={mode} rule={{ ...dunning.default, countryCode: '' }} isNew />;
  if (country === 'padrao') return <DunningOverlay mode={mode} rule={dunning.default} isNew={false} />;
  const rule = dunning.countries.find((c) => c.countryCode === country.toUpperCase());
  if (!rule) notFound();
  return <DunningOverlay mode={mode} rule={rule} isNew={false} />;
}

export async function FounderInvoiceLoader({ mode, invoiceId }: { mode: 'intercepted' | 'page'; invoiceId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) notFound();
  const api = await serverApi();
  const invoice = await load(api.GET('/founder/invoices/{invoiceId}', { params: { path: { invoiceId } } }));
  if (!invoice) notFound();
  return <FounderInvoiceOverlay mode={mode} invoice={invoice} issuer={BRAND_NAME} />;
}
