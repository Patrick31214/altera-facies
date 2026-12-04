import { load, serverApi } from '@/lib/api/server';
import { PortalView } from '../PortalView';
import { notPartner } from './shared';

/** /parceiro: the signed-in partner's portal (the API checks that the account owns a partner record). */
export async function PortalScreen() {
  const api = await serverApi();
  const data = await load(api.GET('/partner/me'));
  if (!data) return notPartner();
  return <PortalView data={data} />;
}
