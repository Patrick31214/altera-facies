import { FounderBillingScreen, FounderInvoiceLoader } from '@/features/founder/billing/FounderBillingScreen';

export default async function FounderInvoicePage({ params }: PageProps<'/founder/cobranca/faturas/[invoiceId]'>) {
  const { invoiceId } = await params;
  return (
    <>
      <FounderBillingScreen />
      <FounderInvoiceLoader mode="page" invoiceId={invoiceId} />
    </>
  );
}
