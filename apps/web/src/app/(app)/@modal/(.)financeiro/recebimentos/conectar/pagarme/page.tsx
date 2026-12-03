import { PagarmeLoader } from '@/features/payments/PaymentsScreens';

export default function InterceptedPagarmeConnect() {
  return <PagarmeLoader mode="intercepted" />;
}
