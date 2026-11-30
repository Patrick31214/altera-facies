import { redirect } from 'next/navigation';
import { getSession } from '@/lib/api/server';

export default async function Root() {
  redirect((await getSession()) ? '/inicio' : '/entrar');
}
