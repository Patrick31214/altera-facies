'use client';

import { Button, Checkbox, Field, Select, TextInput, Textarea } from '@af/ui';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { WithOverlay, fieldError } from '../founder/shared';
import { KIND_PATH, PartnerError, type CommissionRule, type PartnerKind } from './shared';
import './partners.css';

export function NewPartnerOverlay({ mode, kind, rules }: { mode: 'intercepted' | 'page'; kind: PartnerKind; rules: readonly CommissionRule[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const [f, setF] = useState({ displayName: '', email: '', origin: '', ruleId: '', dealLabel: '', dealTerms: '', notes: '', code: '', landingPath: '/', invite: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const formId = 'partner-new';
  const valid = f.displayName.trim().length >= 2 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim());
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  return (
    <RouteSheet
      mode={mode}
      parentHref={KIND_PATH[kind]}
      size="lg"
      eyebrow={t('partners.title')}
      title={kind === 'affiliate' ? t('partners.new.affiliate') : t('partners.new.partner')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" form={formId} loading={busy} disabled={!valid}>
                {t('partners.form.create')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <WithOverlay>
        {(overlay) => (
          <form
            id={formId}
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid) return;
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await call((api) =>
                    api.POST('/founder/partners', {
                      body: {
                        kind,
                        displayName: f.displayName.trim(),
                        email: f.email.trim(),
                        ...(f.origin.trim() ? { origin: f.origin.trim() } : {}),
                        ...(f.ruleId ? { commissionRuleId: f.ruleId } : {}),
                        ...(f.dealLabel.trim() ? { dealLabel: f.dealLabel.trim() } : {}),
                        ...(f.dealTerms.trim() ? { dealTerms: f.dealTerms.trim() } : {}),
                        ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
                        link: { ...(f.code.trim() ? { code: f.code.trim().toUpperCase() } : {}), landingPath: f.landingPath || '/' },
                        invite: f.invite,
                      },
                    }),
                  );
                  overlay.closeAfterSave(f.invite ? t('partners.created') : t('partners.createdNoInvite'));
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <div className="founder-fields founder-fields--wide">
              <Field label={t('partners.form.name')} required error={fieldError(t, error, 'displayName')}>
                <TextInput value={f.displayName} maxLength={200} onChange={(e) => set('displayName', e.target.value)} />
              </Field>
              <Field label={t('partners.form.email')} required error={fieldError(t, error, 'email')}>
                <TextInput type="email" value={f.email} maxLength={254} autoComplete="off" onChange={(e) => set('email', e.target.value)} />
              </Field>
              <Field label={t('partners.form.origin')} hint={t('partners.form.originHint')} optional>
                <TextInput value={f.origin} maxLength={120} onChange={(e) => set('origin', e.target.value)} />
              </Field>
              <Field label={t('partners.form.rule')} optional>
                <Select value={f.ruleId || 'default'} onValueChange={(v) => set('ruleId', v === 'default' ? '' : v)} options={[{ value: 'default', label: t('partners.form.ruleDefault') }, ...rules.map((r) => ({ value: r.id, label: r.name }))]} />
              </Field>
              <Field label={t('partners.form.code')} hint={t('partners.form.codeHint')} optional error={fieldError(t, error, 'link.code')}>
                <TextInput value={f.code} maxLength={40} autoCapitalize="characters" onChange={(e) => set('code', e.target.value.toUpperCase())} />
              </Field>
              <Field label={t('partners.form.landing')} optional error={fieldError(t, error, 'link.landingPath')}>
                <TextInput value={f.landingPath} maxLength={200} onChange={(e) => set('landingPath', e.target.value)} />
              </Field>
            </div>
            {kind === 'partner' && (
              <div className="founder-fields founder-fields--wide">
                <Field label={t('partners.form.dealLabel')} hint={t('partners.form.dealLabelHint')} optional>
                  <TextInput value={f.dealLabel} maxLength={120} onChange={(e) => set('dealLabel', e.target.value)} />
                </Field>
                <Field label={t('partners.form.dealTerms')} optional>
                  <Textarea value={f.dealTerms} maxLength={2000} onChange={(e) => set('dealTerms', e.target.value)} />
                </Field>
              </div>
            )}
            <Field label={t('partners.form.notes')} optional>
              <Textarea value={f.notes} maxLength={2000} onChange={(e) => set('notes', e.target.value)} />
            </Field>
            <Checkbox checked={f.invite} onCheckedChange={(v) => set('invite', v)} label={t('partners.form.invite')} />
            <PartnerError error={error} />
          </form>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}

// ── One affiliate / partner ───────────────────────────────────────────────────────
