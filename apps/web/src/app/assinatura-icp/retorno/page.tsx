import type { Metadata } from 'next';
import { IcpReturnPage } from '@/features/documents/IcpReturnPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT())('documents.icpReturn.meta'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : null);

/** Where the API sends the professional back from the PSC (see IcpReturnPage). */
export default async function IcpReturn({ searchParams }: PageProps<'/assinatura-icp/retorno'>) {
  const sp = await searchParams;
  const result = one(sp.resultado);
  return (
    <IcpReturnPage
      t={await getT()}
      result={result === 'signed' || result === 'failed' ? result : 'invalid'}
      reason={one(sp.motivo)}
      patientId={one(sp.paciente)}
      documentId={one(sp.documento)}
    />
  );
}
