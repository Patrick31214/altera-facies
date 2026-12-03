import { EmptyState } from '@af/ui';
import { getT } from '@/lib/locale';

export async function notPartner() {
  const t = await getT();
  return <EmptyState size="roomy" title={t('partners.portal.title')} description={t('partners.portal.notPartner')} />;
}
