import { InvoiceOverlayLoader } from '@/features/billing/BillingScreens/InvoiceOverlayLoader';
import { SubscriptionScreen } from '@/features/billing/BillingScreens/SubscriptionScreen';

export default async function InvoicePage({ params }: PageProps<'/assinatura/faturas/[invoiceId]'>) {
  const { invoiceId } = await params;
  return (
    <>
      <SubscriptionScreen />
      <InvoiceOverlayLoader mode="page" invoiceId={invoiceId} />
    </>
  );
}
