import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays';

export default function InterceptedNewPromoCode() {
  return <PromoCodeOverlayLoader mode="intercepted" parentHref="/founder/promocoes" />;
}
