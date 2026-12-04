'use client';

import { Button, Field, Icon, TextInput, useToast } from '@af/ui';
import { Copy } from '@af/ui/icons';
import { useApp } from '@/lib/app-context';

/** A read-only field with a copy button (promo links, invitation links). */
export function CopyField({ label, value, hideLabel }: { label: string; value: string; hideLabel?: boolean }) {
  const { t } = useApp();
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t('common.copied'));
    } catch {
      toast.error(t('founder.err.copy'));
    }
  };
  return (
    <Field label={label} hideLabel={hideLabel}>
      <TextInput
        readOnly
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        trailing={
          <Button size="sm" variant="primary" leadingIcon={<Icon icon={Copy} />} onClick={() => void copy()}>
            {t('common.copy')}
          </Button>
        }
      />
    </Field>
  );
}
