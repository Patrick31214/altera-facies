import { PromoLinkOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoLinkOverlayLoader';
import { PromotionsScreen } from '@/features/founder/promos/PromotionsScreen';

/** "Novo link" opened directly: the promotions page with the overlay over it. */
export default async function NewPromoLinkPage({ searchParams }: PageProps<'/founder/promocoes/links/novo'>) {
  const sp = await searchParams;
  return (
    <>
      <PromotionsScreen />
      <PromoLinkOverlayLoader mode="page" parentHref="/founder/promocoes#links" codeId={typeof sp.codigo === 'string' ? sp.codigo : null} />
    </>
  );
}
