import { FounderInvoiceLoader } from '@/features/founder/billing/FounderBillingScreen';

export default async function InterceptedFounderInvoice({ params }: PageProps<'/founder/cobranca/faturas/[invoiceId]'>) {
  const { invoiceId } = await params;
  return <FounderInvoiceLoader mode="intercepted" invoiceId={invoiceId} />;
}
