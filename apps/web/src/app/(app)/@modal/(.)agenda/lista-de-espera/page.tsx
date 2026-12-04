import { WaitlistOverlayRoute } from '@/features/agenda/routes/WaitlistOverlayRoute';

export default async function Page({ searchParams }: PageProps<'/agenda/lista-de-espera'>) {
  return <WaitlistOverlayRoute mode="intercepted" searchParams={await searchParams} />;
}
