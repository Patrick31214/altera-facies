import { notFound, redirect } from 'next/navigation';
import { cleanReferralCode } from '@/lib/locale';
import { siteLocaleOf } from '@/lib/page';

/** A referral link (/pt-br/indicacao/CODE) carries the code into the waitlist form. */
export default async function ReferralLink({ params }: PageProps<'/[locale]/indicacao/[code]'>) {
  const { locale: l, code: raw } = await params;
  const locale = siteLocaleOf(l);
  const code = cleanReferralCode(raw);
  if (!code) notFound();
  redirect(`/${locale}?ref=${encodeURIComponent(code)}#lista`);
}
