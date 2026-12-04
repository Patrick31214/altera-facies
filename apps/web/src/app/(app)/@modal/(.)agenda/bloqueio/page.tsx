import { TimeOffOverlayRoute } from '@/features/agenda/routes/TimeOffOverlayRoute';

export default async function Page({ searchParams }: PageProps<'/agenda/bloqueio'>) {
  return <TimeOffOverlayRoute mode="intercepted" searchParams={await searchParams} />;
}
