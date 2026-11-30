import { PromoCodeOverlayLoader } from '@/features/founder/promos/PromoOverlays';

export default function InterceptedPlansNewCode() {
  return <PromoCodeOverlayLoader mode="intercepted" parentHref="/founder/planos" />;
}
