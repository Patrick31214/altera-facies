import { PagarmeLoader, ReceivingScreen } from '@/features/payments/PaymentsScreens';

export default function PagarmeConnectPage() {
  return (
    <>
      <ReceivingScreen />
      <PagarmeLoader mode="page" />
    </>
  );
}
