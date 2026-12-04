import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays/PromoCodeOverlayLoader';

export default function InterceptedPlansNewCode() {
  return <PromoCodeOverlayLoader mode="intercepted" parentHref="/founder/planos" />;
}
