import type { Metadata } from 'next';
import { LegalPage } from '@/components/LegalPage';
import { siteT } from '@/i18n';
import { siteLocaleOf } from '@/lib/page';

export async function generateMetadata({ params }: PageProps<'/[locale]/privacidade'>): Promise<Metadata> {
  const locale = siteLocaleOf((await params).locale);
  return { title: siteT(locale)('privacy.title'), alternates: { canonical: `/${locale}/privacidade` } };
}

export default async function PrivacyPage({ params }: PageProps<'/[locale]/privacidade'>) {
  return <LegalPage locale={siteLocaleOf((await params).locale)} kind="privacy" />;
}
