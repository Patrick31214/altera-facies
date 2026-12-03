import type { Metadata } from 'next';
import { FounderBillingScreen, billingTabOf } from '@/features/founder/billing/FounderBillingScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('fbilling.title') };
}

/** Build 4 — invoices of every clinic, dunning rules and payments health. */
export default async function FounderBillingPage({ searchParams }: PageProps<'/founder/cobranca'>) {
  const sp = await searchParams;
  return <FounderBillingScreen tab={billingTabOf(sp.aba)} overdue={sp.atraso === '1'} />;
}
