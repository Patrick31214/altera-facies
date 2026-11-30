import type { ReactNode } from 'react';
import { requireSession } from '@/lib/api/server';

/** Everything inside requires a fully signed-in (2FA-verified) session. */
export default async function SignedInLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  await requireSession();
  return (
    <>
      {children}
      {modal}
    </>
  );
}
