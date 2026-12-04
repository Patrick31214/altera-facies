import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AgendaPage } from '@/features/agenda/AgendaPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('agenda.title') };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The agenda. `?agendamento=<id>` (links from the Copilot) goes to that appointment's own address,
 * which shows it over the agenda with the same day and filters (and keeps this page's bundle lean).
 */
export default async function Page({ searchParams }: PageProps<'/agenda'>) {
  const sp = await searchParams;
  const id = typeof sp.agendamento === 'string' && UUID.test(sp.agendamento) ? sp.agendamento : null;
  if (id) {
    const rest = new URLSearchParams();
    for (const [key, value] of Object.entries(sp)) {
      if (key === 'agendamento' || value === undefined) continue;
      for (const v of Array.isArray(value) ? value : [value]) rest.append(key, v);
    }
    const query = rest.toString();
    redirect(`/agenda/consultas/${id}${query ? `?${query}` : ''}`);
  }
  return <AgendaPage searchParams={sp} />;
}
