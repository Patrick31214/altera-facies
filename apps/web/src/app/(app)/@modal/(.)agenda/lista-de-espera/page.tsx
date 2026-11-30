import { WaitlistOverlayRoute } from '@/features/agenda/routes';

export default async function Page({ searchParams }: PageProps<'/agenda/lista-de-espera'>) {
  return <WaitlistOverlayRoute mode="intercepted" searchParams={await searchParams} />;
}
