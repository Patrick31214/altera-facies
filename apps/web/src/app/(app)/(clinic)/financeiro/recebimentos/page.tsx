import type { Metadata } from 'next';
import { ReceivingScreen } from '@/features/payments/PaymentsScreens';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('payments.title') };
}

/** Build 4 — receiving accounts (patients pay the clinic directly) and patient charges. */
export default function ReceivingPage() {
  return <ReceivingScreen />;
}
