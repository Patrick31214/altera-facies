import type { Metadata } from 'next';
import { getT } from '@/lib/locale';
import { ContactRoute, ManagePage } from '@/features/emergency/routes';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('emergency.manage.newContact') };
}

export default async function Page({ searchParams }: PageProps<'/emergencia/contatos/novo'>) {
  const sp = await searchParams;
  return (
    <>
      <ManagePage searchParams={{ tab: 'contatos' }} />
      <ContactRoute mode="page" contactId={null} searchParams={sp} />
    </>
  );
}
