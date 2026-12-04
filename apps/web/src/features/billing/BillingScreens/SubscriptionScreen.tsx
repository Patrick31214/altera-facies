import { EmptyState, TopBar } from '@af/ui';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { SubscriptionView } from '../SubscriptionView';

/** Loads /assinatura (the organization's subscription and invoices). */
export async function SubscriptionScreen() {
  const api = await serverApi();
  const [status, invoices] = await Promise.all([load(api.GET('/org/billing/subscription')), load(api.GET('/org/billing/invoices', { params: { query: { limit: 25 } } }))]);
  if (!status) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('billing.title')} actions={<ClinicTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <SubscriptionView status={status} invoices={invoices} />;
}
