import { BRAND_NAME } from '@af/config/brand';
import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { InvoiceOverlay } from '../BillingOverlays';

export async function InvoiceOverlayLoader({ mode, invoiceId }: { mode: 'intercepted' | 'page'; invoiceId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) notFound();
  const api = await serverApi();
  const invoice = await load(api.GET('/org/billing/invoices/{invoiceId}', { params: { path: { invoiceId } } }));
  if (!invoice) notFound();
  return <InvoiceOverlay mode={mode} invoice={invoice} parentHref="/assinatura#faturas" issuer={BRAND_NAME} />;
}
