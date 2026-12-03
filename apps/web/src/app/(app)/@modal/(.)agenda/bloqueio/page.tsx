import { TimeOffOverlayRoute } from '@/features/agenda/routes';

export default async function Page({ searchParams }: PageProps<'/agenda/bloqueio'>) {
  return <TimeOffOverlayRoute mode="intercepted" searchParams={await searchParams} />;
}
