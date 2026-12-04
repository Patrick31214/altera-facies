import { SettingsOverlayRoute } from '@/features/agenda/routes/SettingsOverlayRoute';

export default async function Page({ searchParams }: PageProps<'/agenda/configuracoes'>) {
  return <SettingsOverlayRoute mode="intercepted" searchParams={await searchParams} />;
}
