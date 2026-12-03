import { ContactRoute } from '@/features/emergency/routes/ContactRoute';

export default async function Page({ params, searchParams }: PageProps<'/emergencia/contatos/[contactId]'>) {
  const [{ contactId }, sp] = await Promise.all([params, searchParams]);
  return <ContactRoute mode="intercepted" contactId={contactId} searchParams={sp} />;
}
