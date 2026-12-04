import type { Metadata } from 'next';
import { DocumentsList } from '@/components/records/DocumentsList';
import { activePatient, load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('documents.title') };
}

/** "Documentos": what to sign, and the signed copies to download, from every clinic. */
export default async function DocumentsPage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  const [page, t] = await Promise.all([load(api.GET('/portal/documents', { params: { query: {} } })), getT()]);
  const awaiting = page?.awaitingCount ?? 0;
  return (
    <div className="page">
      <div>
        <h1 className="portal-title">{t('documents.title')}</h1>
        <p className="muted">{awaiting > 0 ? t('documents.awaiting', { count: awaiting }) : t('documents.subtitle')}</p>
      </div>
      <DocumentsList first={page ?? { items: [], nextCursor: null }} timeZone={patient.clinic.timeZone} />
    </div>
  );
}
