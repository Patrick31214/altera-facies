'use client';

import { Logo, Wordmark } from '@af/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ProfileMenu } from '@/components/shell/ProfileMenu';
import { useApp } from '@/lib/app-context';
import '../partners.css';

/** The partner portal's shell: a compact header (brand, title, profile) over a single column, mobile first. */
export function PortalShell({ children }: { children: ReactNode }) {
  const { t } = useApp();
  return (
    <div className="pt-portal">
      <header className="pt-portal__header">
        <Link href="/parceiro" className="brand-link" aria-label={t('partners.portal.title')}>
          <Logo size={26} decorative />
          <Wordmark size="sm" />
        </Link>
        <span className="pt-portal__title">{t('partners.portal.title')}</span>
        <ProfileMenu />
      </header>
      <main id="conteudo" className="pt-portal__main">
        {children}
      </main>
    </div>
  );
}
