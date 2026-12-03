'use client';

import { Button, Field, Select, TextInput } from '@af/ui';
import { useState } from 'react';
import { RouteModal } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError } from '../shared';
import { CopyField } from '../CopyField';
import type { Plan, PromoCode, PromoLink } from '../types';

const TAG = /^[\w.\-:@ ]*$/;

/** Creates a promo link for a code, with campaign tags (/founder/promocoes/links/novo?codigo=…). */
export function PromoLinkOverlay({
  mode,
  parentHref,
  codes,
  plans,
  initialCodeId,
}: {
  mode: 'intercepted' | 'page';
  parentHref: string;
  codes: readonly PromoCode[];
  plans: readonly Plan[];
  initialCodeId: string | null;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const usable = codes.filter((c) => !c.deleted && c.status !== 'archived');
  const [codeId, setCodeId] = useState(initialCodeId && usable.some((c) => c.id === initialCodeId) ? initialCodeId : (usable[0]?.id ?? ''));
  const [planId, setPlanId] = useState('');
  const [slug, setSlug] = useState('');
  const [tags, setTags] = useState({ utmSource: '', utmMedium: '', utmCampaign: '', utmContent: '', ref: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<PromoLink | null>(null);
  const formId = 'founder-promo-link';
  const tagsValid = Object.values(tags).every((v) => TAG.test(v));
  const slugValid = slug === '' || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const nil = (v: string) => (v.trim() ? v.trim() : null);
      const link = await call((api) =>
        api.POST('/founder/promo-links', {
          body: {
            promoCodeId: codeId,
            ...(slug ? { slug } : {}),
            planId: planId || null,
            utmSource: nil(tags.utmSource),
            utmMedium: nil(tags.utmMedium),
            utmCampaign: nil(tags.utmCampaign),
            utmContent: nil(tags.utmContent),
            ref: nil(tags.ref),
          },
        }),
      );
      setCreated(link);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const tag = (key: keyof typeof tags, label: string, hint?: string) => (
    <Field label={label} hint={hint} optional error={!TAG.test(tags[key]) ? t('founder.err.tagChars') : fieldError(t, error, key)}>
      <TextInput value={tags[key]} maxLength={100} spellCheck={false} onChange={(e) => setTags((s) => ({ ...s, [key]: e.target.value }))} />
    </Field>
  );

  return (
    <RouteModal
      mode={mode}
      parentHref={parentHref}
      size="lg"
      eyebrow={t('founder.promo.codeEyebrow')}
      title={created ? t('founder.promo.linkCreated') : t('founder.promo.newLink')}
      description={created ? t('founder.promo.linkCreatedBody') : t('founder.promo.newLinkBody')}
      footer={
        <WithOverlay>
          {(overlay) =>
            created ? (
              <Button onClick={() => overlay.closeAfterSave(t('founder.promo.linkSaved'))}>{t('founder.done')}</Button>
            ) : (
              <>
                <Button variant="ghost" onClick={() => overlay.close()}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" form={formId} loading={busy} disabled={!codeId || !tagsValid || !slugValid}>
                  {t('founder.promo.createLink')}
                </Button>
              </>
            )
          }
        </WithOverlay>
      }
    >
      {created ? (
        <div className="stack">
          <CopyField label={t('founder.promo.linkField', { code: created.code })} value={created.url} />
        </div>
      ) : (
        <form
          id={formId}
          className="founder-editor"
          onSubmit={(e) => {
            e.preventDefault();
            if (codeId && tagsValid && slugValid) void submit();
          }}
        >
          <div className="founder-fields founder-fields--wide">
            <Field label={t('founder.promo.codeLabel')} required error={fieldError(t, error, 'promoCodeId')}>
              <Select value={codeId} onValueChange={setCodeId} options={usable.map((c) => ({ value: c.id, label: c.code, description: c.description ?? undefined }))} />
            </Field>
            <Field label={t('founder.promo.targetPlan')} hint={t('founder.promo.targetPlanHint')} optional error={fieldError(t, error, 'planId')}>
              <Select
                value={planId}
                onValueChange={(v) => setPlanId(v === '-' ? '' : v)}
                placeholder={t('founder.promo.anyPlan')}
                options={[{ value: '-', label: t('founder.promo.anyPlan') }, ...plans.filter((p) => !p.deleted && p.status === 'active').map((p) => ({ value: p.id, label: p.name }))]}
              />
            </Field>
            <Field label={t('founder.promo.slug')} hint={t('founder.promo.slugHint')} optional error={!slugValid ? t('founder.err.slug') : fieldError(t, error, 'slug')}>
              <TextInput value={slug} maxLength={60} spellCheck={false} onChange={(e) => setSlug(e.target.value.toLowerCase())} />
            </Field>
            {tag('ref', t('founder.promo.ref'), t('founder.promo.refHint'))}
            {tag('utmSource', t('founder.promo.utmSource'), t('founder.promo.utmSourceHint'))}
            {tag('utmMedium', t('founder.promo.utmMedium'), t('founder.promo.utmMediumHint'))}
            {tag('utmCampaign', t('founder.promo.utmCampaign'))}
            {tag('utmContent', t('founder.promo.utmContent'))}
          </div>
          <ActionError error={error} />
        </form>
      )}
    </RouteModal>
  );
}
