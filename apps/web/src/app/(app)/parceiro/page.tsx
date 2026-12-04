import type { Metadata } from 'next';
import { PortalScreen } from '@/features/partners/portal/PortalScreen/PortalScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('partners.portal.title') };
}

/** The partner's portal: links, referrals, earnings, payouts and tax data. */
export default function Page() {
  return <PortalScreen />;
}
