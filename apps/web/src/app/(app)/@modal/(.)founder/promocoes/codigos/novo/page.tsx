import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';

export default function InterceptedNewPromoCode() {
  return <PromoCodeOverlayLoader mode="intercepted" parentHref="/founder/promocoes" />;
}
