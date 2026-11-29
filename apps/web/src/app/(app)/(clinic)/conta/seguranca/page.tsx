import { redirect } from 'next/navigation';

/** /conta/seguranca is a section of "Minha conta". */
export default function SecurityIndex() {
  redirect('/conta#seguranca');
}
