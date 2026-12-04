import type { Metadata } from 'next';
import { LegalPage } from '@/components/LegalPage';
import { siteT } from '@/i18n';
import { siteLocaleOf } from '@/lib/page';

export async function generateMetadata({ params }: PageProps<'/[locale]/termos'>): Promise<Metadata> {
  const locale = siteLocaleOf((await params).locale);
  return { title: siteT(locale)('terms.title'), alternates: { canonical: `/${locale}/termos` } };
}

export default async function TermsPage({ params }: PageProps<'/[locale]/termos'>) {
  return <LegalPage locale={siteLocaleOf((await params).locale)} kind="terms" />;
}
