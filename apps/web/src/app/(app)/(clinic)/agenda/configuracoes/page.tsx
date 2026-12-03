import type { Metadata } from 'next';
import { AgendaPage } from '@/features/agenda/AgendaPage';
import { SettingsOverlayRoute } from '@/features/agenda/routes/SettingsOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('agenda.settings.title') };
}

/** Opened directly: the agenda with this overlay over it. */
export default async function Page({ searchParams }: PageProps<'/agenda/configuracoes'>) {
  const sp = await searchParams;
  return (
    <>
      <AgendaPage searchParams={sp} />
      <SettingsOverlayRoute mode="page" searchParams={sp} />
    </>
  );
}
