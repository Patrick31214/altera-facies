import { PromoLinkOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoLinkOverlayLoader';

export default async function InterceptedNewPromoLink({ searchParams }: PageProps<'/founder/promocoes/links/novo'>) {
  const sp = await searchParams;
  return <PromoLinkOverlayLoader mode="intercepted" parentHref="/founder/promocoes#links" codeId={typeof sp.codigo === 'string' ? sp.codigo : null} />;
}
