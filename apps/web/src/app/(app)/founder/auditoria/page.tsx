import type { Metadata } from 'next';
import { AuditScreen, auditFiltersOf } from '@/features/founder/audit/AuditScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('founder.audit.title') };
}

/** The platform audit log; filters and the highlighted event live in the URL. */
export default async function FounderAuditPage({ searchParams }: PageProps<'/founder/auditoria'>) {
  return <AuditScreen {...auditFiltersOf(await searchParams)} />;
}
