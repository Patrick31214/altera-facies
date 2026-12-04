import { redirect } from 'next/navigation';

/** Documents are issued from each patient's record; the module's own page is its templates. */
export default function DocumentsPage() {
  redirect('/documentos/modelos');
}
