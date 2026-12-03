import { NewChargeLoader, ReceivingScreen } from '@/features/payments/PaymentsScreens';

export default function NewChargePage() {
  return (
    <>
      <ReceivingScreen />
      <NewChargeLoader mode="page" />
    </>
  );
}
