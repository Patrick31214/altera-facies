import type { Metadata } from 'next';
import { SubscriptionScreen } from '@/features/billing/BillingScreens';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('billing.title') };
}

/** Build 4 — the organization's subscription, invoices and receipts. */
export default function SubscriptionPage() {
  return <SubscriptionScreen />;
}
