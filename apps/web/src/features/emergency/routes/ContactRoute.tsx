import { ContactSheet, type ContactPrefill } from '../ContactSheet';
import { type SearchParams, first, UUID, caps } from './shared';

export async function ContactRoute({ mode, contactId, searchParams }: { mode: 'intercepted' | 'page'; contactId: string | null; searchParams: SearchParams }) {
  const c = await caps();
  if (!c.contactManage) return null;
  if (contactId !== null && !UUID.test(contactId)) return null;
  const prefill: ContactPrefill = { name: first(searchParams.nome), phone: first(searchParams.telefone), role: first(searchParams.funcao), kind: first(searchParams.tipo) };
  return <ContactSheet mode={mode} contactId={contactId} prefill={prefill} />;
}
