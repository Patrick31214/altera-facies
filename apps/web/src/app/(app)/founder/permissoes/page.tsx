import type { Metadata } from 'next';
import { PermissionsScreen } from '@/features/founder/permissions/PermissionsScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.perms.title') };
}

/** The permission catalog and the platform role templates (read-only; roles are edited in /founder/equipe). */
export default function FounderPermissionsPage() {
  return <PermissionsScreen />;
}
