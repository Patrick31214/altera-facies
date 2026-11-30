import { redirect } from 'next/navigation';

/** /conta/seguranca/passkeys is a section of "Minha conta". */
export default function PasskeysIndex() {
  redirect('/conta#passkeys');
}
