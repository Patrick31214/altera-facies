import { PromoLinkOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoLinkOverlayLoader';
import { PromotionsBackdrop } from '@/features/founder/promos/PromotionsBackdrop';

/** "Novo link" opened directly: the promotions page with the overlay over it. */
export default async function NewPromoLinkPage({ searchParams }: PageProps<'/founder/promocoes/links/novo'>) {
  const sp = await searchParams;
  return (
    <>
      <PromotionsBackdrop />
      <PromoLinkOverlayLoader mode="page" parentHref="/founder/promocoes#links" codeId={typeof sp.codigo === 'string' ? sp.codigo : null} />
    </>
  );
}
