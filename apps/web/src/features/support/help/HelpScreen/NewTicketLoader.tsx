import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { NewTicketOverlay } from '../NewTicketOverlay';

export async function NewTicketLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const cats = await load(api.GET('/org/support/categories'));
  if (!cats) notFound();
  return <NewTicketOverlay mode={mode} categories={cats.items} />;
}
