'use client';

import { Button, Card, Field, Pill, Select, Skeleton, useToast, type PillTone } from '@af/ui';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';

interface Access {
  readonly status: 'none' | 'invited' | 'active' | 'revoked';
  readonly contactHint: string | null;
  readonly invitedAt: string | null;
  readonly invitedBy: string | null;
  readonly inviteChannel: 'whatsapp' | 'email' | null;
  readonly inviteExpiresAt: string | null;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
  readonly revokeReason: string | null;
  readonly contacts: readonly { id: string; kind: 'phone' | 'email'; hint: string; channel: 'whatsapp' | 'email' }[];
}

const TONES: Record<Access['status'], PillTone> = { none: 'line', invited: 'warn', active: 'ok', revoked: 'neutral' };

/**
 * The patient's portal access, in the patient record: invite (by WhatsApp or e-mail, to a
 * contact the clinic has), send a new invitation, or revoke (with a reason, audited). Shown to
 * whoever may read it; each action to whoever holds its permission (the server enforces).
 */
export function PortalAccessCard({ patientId, archived }: { patientId: string; archived: boolean }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const toast = useToast();
  const [access, setAccess] = useState<Access | null>(null);
  const [contactId, setContactId] = useState('');
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState(false);

  const load = useCallback(() => call((api) => api.GET('/patients/{patientId}/portal', { params: { path: { patientId } } })), [call, patientId]);

  useEffect(() => {
    let live = true;
    load().then(
      (a) => live && setAccess(a),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [load]);

  if (!can('portal.access.read')) return null;
  if (!access) {
    return (
      <Card eyebrow={t('portal.access.title')}>
        <Skeleton height={48} />
      </Card>
    );
  }

  const chosen = contactId || access.contacts[0]?.id || '';
  const invite = async () => {
    if (!chosen) return;
    setBusy(true);
    try {
      setAccess(await call((api) => api.POST('/patients/{patientId}/portal/invite', { params: { path: { patientId } }, body: { contactId: chosen } })));
      toast.success(t('portal.access.invitedToast'));
    } catch {
      toast.error();
    } finally {
      setBusy(false);
    }
  };

  const channel = (c: 'whatsapp' | 'email' | null) => (c ? t(`portal.channel.${c}`) : '—');
  const canInvite = can('portal.access.invite') && !archived && access.status !== 'active';

  return (
    <Card
      eyebrow={t('portal.access.title')}
      actions={
        <Pill size="sm" tone={TONES[access.status]} dot>
          {t(`portal.access.status.${access.status}`)}
        </Pill>
      }
    >
      <div className="patient-stack">
        {access.status === 'none' && <p className="small">{t('portal.access.none')}</p>}
        {access.status === 'invited' && (
          <p className="small">
            {t('portal.access.invited', {
              by: access.invitedBy ?? '—',
              date: fmt.date(access.invitedAt!),
              contact: access.contactHint ?? '—',
              channel: channel(access.inviteChannel),
              expires: access.inviteExpiresAt ? fmt.dateTime(access.inviteExpiresAt) : '—',
            })}
          </p>
        )}
        {access.status === 'active' && <p className="small">{t('portal.access.active', { date: fmt.date(access.acceptedAt!), contact: access.contactHint ?? '—' })}</p>}
        {access.status === 'revoked' && <p className="small">{t('portal.access.revoked', { date: fmt.date(access.revokedAt!), reason: access.revokeReason ?? '—' })}</p>}

        {canInvite &&
          (access.contacts.length === 0 ? (
            <p className="muted small">{t('portal.access.noContacts')}</p>
          ) : (
            <div className="patient-actions-row">
              {access.contacts.length > 1 && (
                <Field label={t('portal.access.contact')}>
                  <Select size="sm" value={chosen} onValueChange={setContactId} options={access.contacts.map((c) => ({ value: c.id, label: `${c.hint} · ${channel(c.channel)}` }))} />
                </Field>
              )}
              <Button size="sm" loading={busy} onClick={() => void invite()}>
                {access.status === 'none' ? t('portal.access.invite') : t('portal.access.reinvite')}
              </Button>
            </div>
          ))}

        {can('portal.access.revoke') && (access.status === 'active' || access.status === 'invited') && (
          <div className="patient-actions-row">
            <Button size="sm" variant="ghost" onClick={() => setRevoking(true)}>
              {t('portal.access.revoke')}
            </Button>
          </div>
        )}
      </div>
      <ReasonModal
        open={revoking}
        onOpenChange={setRevoking}
        title={t('portal.access.revokeTitle')}
        description={t('portal.access.revokeBody')}
        confirmLabel={t('portal.access.revoke')}
        danger
        onConfirm={async (reason) => {
          await call((api) => api.POST('/patients/{patientId}/portal/revoke', { params: { path: { patientId } }, body: { reason } }));
          toast.success(t('portal.access.revokedToast'));
          setAccess(await load());
        }}
      />
    </Card>
  );
}
