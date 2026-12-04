import type { Metadata } from 'next';
import { getT } from '@/lib/locale';
import { ContactRoute } from '@/features/emergency/routes/ContactRoute';
import { ManagePage } from '@/features/emergency/routes/ManagePage';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('emergency.manage.contacts') };
}

export default async function Page({ params, searchParams }: PageProps<'/emergencia/contatos/[contactId]'>) {
  const [{ contactId }, sp] = await Promise.all([params, searchParams]);
  return (
    <>
      <ManagePage searchParams={{ tab: 'contatos' }} />
      <ContactRoute mode="page" contactId={contactId} searchParams={sp} />
    </>
  );
}
