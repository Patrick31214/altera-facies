import { InvoiceOverlayLoader } from '@/features/billing/BillingScreens';

export default async function InterceptedInvoice({ params }: PageProps<'/assinatura/faturas/[invoiceId]'>) {
  const { invoiceId } = await params;
  return <InvoiceOverlayLoader mode="intercepted" invoiceId={invoiceId} />;
}
