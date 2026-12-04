import { Suspense } from 'react';
import { NewPatientSheet } from '@/features/patients/NewPatientSheet';

export default function Page() {
  return (
    <Suspense>
      <NewPatientSheet mode="intercepted" />
    </Suspense>
  );
}
