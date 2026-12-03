import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { ClinicsView, type ClinicStatusFilter } from '../ClinicsView';

/** Loads /founder/clinicas (search and status filter from the URL). */
export async function ClinicsScreen({ q = '', status = null }: { q?: string; status?: ClinicStatusFilter }) {
  const api = await serverApi();
  const first = await load(
    api.GET('/founder/organizations', { params: { query: { limit: 50, ...(q.length >= 2 ? { q } : {}), ...(status ? { status } : {}) } } }),
  );
  if (!first) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('founder.clinics.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return <ClinicsView key={`${q}|${status ?? ''}`} first={first} q={q} status={status} />;
}
