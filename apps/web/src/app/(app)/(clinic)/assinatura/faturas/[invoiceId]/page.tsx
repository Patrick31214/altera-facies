import { InvoiceOverlayLoader, SubscriptionScreen } from '@/features/billing/BillingScreens';

export default async function InvoicePage({ params }: PageProps<'/assinatura/faturas/[invoiceId]'>) {
  const { invoiceId } = await params;
  return (
    <>
      <SubscriptionScreen />
      <InvoiceOverlayLoader mode="page" invoiceId={invoiceId} />
    </>
  );
}
