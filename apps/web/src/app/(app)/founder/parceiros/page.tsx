import type { Metadata } from 'next';
import { PartnersScreen } from '@/features/partners/PartnersScreen/PartnersScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('partners.titlePartners') };
}

/** Build 4 — screen 16: partners (Smart Purchase); the trash view lives in the URL. */
export default async function Page({ searchParams }: PageProps<'/founder/parceiros'>) {
  const sp = await searchParams;
  return <PartnersScreen kind="partner" trash={sp.lixeira === '1'} />;
}
