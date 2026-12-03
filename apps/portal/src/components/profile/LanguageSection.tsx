'use client';

import { Card, SegmentedControl, useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { LOCALES, type Locale } from '@/i18n';
import { errorText, usePortal } from '@/lib/portal';

/** The portal's language (saved on the account: every device and every message follows it). */
export function LanguageSection() {
  const { t, locale, call } = usePortal();
  const router = useRouter();
  const toast = useToast();
  const [value, setValue] = useState<Locale>(locale);

  const change = async (next: Locale) => {
    const before = value;
    setValue(next);
    try {
      await call((api, idem) => api.PATCH('/portal/profile', { body: { locale: next }, headers: idem }));
      router.refresh();
      toast.success();
    } catch (error) {
      setValue(before);
      toast.error(errorText(t, error));
    }
  };

  return (
    <Card padding="md" title={t('profile.language')}>
      <SegmentedControl<Locale> aria-label={t('profile.language')} fullWidth value={value} onValueChange={(l) => void change(l)} options={LOCALES.map((l) => ({ value: l, label: t(`profile.language.${l}`) }))} />
    </Card>
  );
}
