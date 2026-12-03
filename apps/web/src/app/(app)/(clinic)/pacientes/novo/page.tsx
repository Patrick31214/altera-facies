import { Suspense } from 'react';
import { PatientsBackdrop } from '@/features/patients/PatientsBackdrop';
import { NewPatientSheet } from '@/features/patients/NewPatientSheet';

/** Opened directly: the list with the new-patient sheet over it. */
export default function NewPatientPage() {
  return (
    <Suspense>
      <PatientsBackdrop />
      <NewPatientSheet mode="page" />
    </Suspense>
  );
}
