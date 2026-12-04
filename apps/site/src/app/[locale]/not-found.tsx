import Link from 'next/link';
import { siteT } from '@/i18n';

export default function NotFound() {
  const t = siteT('pt-br');
  return (
    <main id="conteudo" className="page">
      <div className="wrap prose">
        <h1 className="title sec__title">{t('notFound.title')}</h1>
        <p>
          <Link href="/pt-br">{t('confirm.back')}</Link>
        </p>
      </div>
    </main>
  );
}
