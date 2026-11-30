'use client';

import { Button, Field, Icon, Modal, Pill, Textarea, TextInput } from '@af/ui';
import { Check, Copy } from '@phosphor-icons/react';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { useOverlay } from '@/components/overlay/RouteOverlay';
import { useApp } from '@/lib/app-context';
import type { Member, ScopeType, Unit } from './types';
import './team.css';

/** Date formatting in the person's language and time zone. */
export function useTeamFormat() {
  const { locale, session } = useApp();
  const timeZone = session?.user.timeZone ?? 'America/Sao_Paulo';
  return useMemo(() => {
    const date = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone,
    });
    const dateTime = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
    });
    return {
      date: (iso: string) => date.format(new Date(iso)),
      dateTime: (iso: string) => dateTime.format(new Date(iso)),
    };
  }, [locale, timeZone]);
}

/** Unit names for ids; units the person cannot see are named generically. */
export function useUnitNames(units: readonly Unit[]) {
  const { t } = useApp();
  return useCallback(
    (ids: readonly string[]) => {
      if (!ids.length) return '—';
      const byId = new Map(units.map((u) => [u.id, u.name]));
      return ids.map((id) => byId.get(id) ?? t('team.unitUnknown')).join(' · ');
    },
    [units, t],
  );
}

export function useLevelLabel() {
  const { t } = useApp();
  return useCallback(
    (level: ScopeType) =>
      ({
        platform: t('team.levelPlatform'),
        organization: t('team.levelOrganization'),
        clinic: t('team.levelClinic'),
        own: t('team.levelOwn'),
      })[level],
    [t],
  );
}

export function MemberStatusPill({ status }: { status: Member['status'] }) {
  const { t } = useApp();
  if (status === 'active')
    return (
      <Pill tone="ok" size="sm" dot>
        {t('team.statusActive')}
      </Pill>
    );
  if (status === 'suspended')
    return (
      <Pill tone="warn" size="sm" dot>
        {t('team.statusSuspended')}
      </Pill>
    );
  return (
    <Pill tone="line" size="sm">
      {t('team.statusRemoved')}
    </Pill>
  );
}

export function MfaPill({ enrolled, long }: { enrolled: boolean; long?: boolean }) {
  const { t } = useApp();
  return enrolled ? (
    <Pill tone="ok" size="sm">
      {long ? t('team.mfaOnLong') : t('team.mfaOn')}
    </Pill>
  ) : (
    <Pill tone="warn" size="sm">
      {long ? t('team.mfaOffLong') : t('team.mfaOff')}
    </Pill>
  );
}

/** A link shown once (invitation), with a copy button. */
export function CopyLink({ label, value }: { label: string; value: string }) {
  const { t } = useApp();
  const [copied, setCopied] = useState(false);
  return (
    <div className="team-copy">
      <Field label={label}>
        <TextInput
          value={value}
          readOnly
          onFocus={(e) => e.currentTarget.select()}
          data-testid="team-invite-link"
        />
      </Field>
      <Button
        variant="ghost"
        size="sm"
        leadingIcon={<Icon icon={copied ? Check : Copy} />}
        onClick={() => {
          void navigator.clipboard
            .writeText(value)
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? t('common.copied') : t('team.copyLink')}
      </Button>
    </div>
  );
}

/** Confirmation for a sensitive, audited action; optionally asks for the reason (kept in the audit log). */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  danger,
  withReason,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  withReason?: boolean;
  onConfirm: (reason: string) => Promise<void>;
  children?: ReactNode;
}) {
  const { t } = useApp();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = !withReason || reason.trim().length >= 3;
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      setReason('');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const fields = fieldErrors(error);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setError(null);
          setReason('');
        }
        onOpenChange(o);
      }}
      size="sm"
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            loading={busy}
            disabled={!valid}
            onClick={() => void submit()}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          // Dialogs render in a portal but React events still bubble to an enclosing form.
          e.preventDefault();
          e.stopPropagation();
          void submit();
        }}
      >
        {children}
        {withReason && (
          <Field label={t('common.reason')} hint={t('common.reasonHint')} error={fields.reason} required>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />
          </Field>
        )}
        {error && !fields.reason ? <ErrorText error={error} /> : null}
      </form>
    </Modal>
  );
}

/** A dialog that only informs (e.g. a new invitation link), closed with one button. */
export function InfoDialog({
  title,
  description,
  onClose,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { t } = useApp();
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={title}
      description={description}
      footer={<Button onClick={onClose}>{t('common.close')}</Button>}
    >
      {children}
    </Modal>
  );
}

export type OverlayApi = ReturnType<typeof useOverlay>;

/** Gives the overlay's close/closeAfterSave to content rendered inside it (footers, dialogs). */
export function OverlayConsumer({ children }: { children: (overlay: OverlayApi) => ReactNode }) {
  return <>{children(useOverlay())}</>;
}
