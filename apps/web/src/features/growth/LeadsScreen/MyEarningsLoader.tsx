import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { MyEarningsOverlay } from '../AgentPayouts';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** /founder/agentes/meus-ganhos — only an agent has earnings; anyone else gets a 404. */
export async function MyEarningsLoader({ mode, searchParams }: { mode: 'intercepted' | 'page'; searchParams: SP }) {
  const api = await serverApi();
  const data = await load(api.GET('/founder/agents/me/payouts'));
  if (!data) notFound();
  const focus = one(searchParams.repasse);
  return <MyEarningsOverlay mode={mode} data={data} focus={UUID.test(focus) ? focus : null} returnedFromStripe={one(searchParams.conta) === '1'} />;
}
