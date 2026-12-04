import type { Metadata } from 'next';
import { MessagesThread } from '@/components/messages/MessagesThread';
import { activePatient, getHome, load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('messages.title') };
}

/** The conversation with the clinic (WhatsApp, e-mail and portal messages in one thread). */
export default async function MessagesPage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  const [page, home] = await Promise.all([
    load(api.GET('/portal/patients/{patientId}/messages', { params: { path: { patientId: patient.patientId }, query: {} } })),
    getHome(patient.patientId),
  ]);
  return <MessagesThread first={page ?? { items: [], nextCursor: null }} unread={home?.messages.unread ?? 0} />;
}
