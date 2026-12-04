import type { Metadata } from 'next';
import { PaymentsList } from '@/components/records/PaymentsList';
import { activePatient, load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('payments.title') };
}

/** "Pagamentos": open charges to pay, and the paid ones with their receipts, from every clinic. */
export default async function PaymentsPage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  const [page, t] = await Promise.all([load(api.GET('/portal/payments', { params: { query: {} } })), getT()]);
  const open = page?.openCount ?? 0;
  return (
    <div className="page">
      <div>
        <h1 className="portal-title">{t('payments.title')}</h1>
        <p className="muted">{open > 0 ? t('payments.openCount', { count: open }) : t('payments.subtitle')}</p>
      </div>
      <PaymentsList first={page ?? { items: [], nextCursor: null }} timeZone={patient.clinic.timeZone} />
    </div>
  );
}
