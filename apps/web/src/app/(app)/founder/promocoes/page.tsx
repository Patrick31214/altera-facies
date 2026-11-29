import type { Metadata } from 'next';
import { PromotionsScreen, codesViewOf } from '@/features/founder/promos/PromotionsScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.promos.title') };
}

/** Promo codes, promo links and redemptions (views live in the URL). */
export default async function FounderPromotionsPage({ searchParams }: PageProps<'/founder/promocoes'>) {
  const sp = await searchParams;
  return <PromotionsScreen codesView={codesViewOf(sp.codigos)} linksTrash={sp.links === 'lixeira'} />;
}
