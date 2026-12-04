import { ContactRoute } from '@/features/emergency/routes/ContactRoute';

export default async function Page({ searchParams }: PageProps<'/emergencia/contatos/novo'>) {
  return <ContactRoute mode="intercepted" contactId={null} searchParams={await searchParams} />;
}
