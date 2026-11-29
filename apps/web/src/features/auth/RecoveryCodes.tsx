'use client';

import { BRAND_NAME } from '@af/config/brand';
import { Button, Icon } from '@af/ui';
import { Check, Copy, DownloadSimple } from '@phosphor-icons/react';
import { useId } from 'react';
import { useApp } from '@/lib/app-context';
import { downloadText, useCopy } from './useCopy';

/**
 * The recovery codes, shown once: a readable grid, "copy all" and "download .txt". The codes are
 * never stored by the web app.
 */
export function RecoveryCodes({ codes, email }: { codes: readonly string[]; email?: string | null }) {
  const { t, locale, session } = useApp();
  const { copied, copy } = useCopy();
  const listId = useId();
  const account = email ?? session?.user.email ?? '';

  const fileText = () => {
    const when = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(
      new Date(),
    );
    return [
      t('auth.codes.fileTitle', { brand: BRAND_NAME }),
      account ? t('auth.codes.fileAccount', { email: account }) : null,
      t('auth.codes.fileGenerated', { date: when }),
      '',
      ...codes,
      '',
      t('auth.codes.fileNote'),
      '',
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
  };

  return (
    <div className="stack">
      <p className="small muted" id={`${listId}-hint`}>
        {t('auth.codes.hint')}
      </p>
      <ol
        className="code-grid recovery-codes"
        aria-label={t('auth.codes.listLabel')}
        aria-describedby={`${listId}-hint`}
      >
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ol>
      <div className="row">
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Icon icon={copied ? Check : Copy} />}
          onClick={() => void copy(codes.join('\n'))}
          aria-live="polite"
        >
          {copied ? t('common.copied') : t('auth.codes.copy')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Icon icon={DownloadSimple} />}
          onClick={() =>
            downloadText(
              t('auth.codes.fileName', { brand: BRAND_NAME.toLowerCase().replace(/\s+/g, '-') }),
              fileText(),
            )
          }
        >
          {t('auth.codes.download')}
        </Button>
      </div>
    </div>
  );
}
