import { BookingOverlayRoute } from '@/features/agenda/routes';

export default async function Page({ searchParams }: PageProps<'/agenda/nova'>) {
  return <BookingOverlayRoute mode="intercepted" searchParams={await searchParams} />;
}
