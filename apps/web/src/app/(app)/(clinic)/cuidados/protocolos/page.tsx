import { Suspense } from 'react';
import { CareDashboard } from '@/features/care/CareDashboard';
import { ProtocolsSheet } from '@/features/care/ProtocolsSheet';

export default function ProtocolsPage() {
  return (
    <Suspense>
      <CareDashboard />
      <ProtocolsSheet mode="page" />
    </Suspense>
  );
}
