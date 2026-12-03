'use client';

import { FirstAid } from '@phosphor-icons/react';
import { Icon } from '@af/ui';
import Link from 'next/link';
import { useApp } from '@/lib/app-context';

/** Build 2 · Emergency Assist (screen 9) is one tap away from every clinic page (UI hint; the server enforces). */
export function EmergencyButton() {
  const { t, can } = useApp();
  if (!can('emergency.assist.use')) return null;
  return (
    <Link href="/emergencia" className="emergency-button" aria-label={t('platform.emergency.label')}>
      <Icon icon={FirstAid} size={18} />
      <span>{t('platform.emergency.button')}</span>
    </Link>
  );
}
