import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CareChat } from '@/components/care/CareChat';
import { activePatient, load, serverApi } from '@/lib/api/server';
import { isVisible } from '@/lib/care';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('care.title') };
}

/** One aftercare follow-up as a conversation (screen 12). */
export default async function CarePlanPage({ params }: { params: Promise<{ planId: string }> }) {
  const { planId } = await params;
  const patient = (await activePatient())!;
  const api = await serverApi();
  const care = await load(api.GET('/portal/patients/{patientId}/care', { params: { path: { patientId: patient.patientId } } }));
  const plan = care?.items.find((p) => p.id === planId);
  if (!plan || !isVisible(plan)) notFound();
  return <CareChat plan={plan} />;
}
