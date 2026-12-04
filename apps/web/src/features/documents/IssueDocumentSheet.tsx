'use client';

import { ApiError } from '@af/sdk';
import { Button, EmptyState, Field, Pill, RadioCardGroup, Select, Skeleton, useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { MessageKey } from '@/i18n';
import { useFmt } from '../founder/shared';
import { TEMPLATE_VARIABLES, type IssueOptions } from './types';
import './documents.css';

/**
 * Issue a document for the patient (`/pacientes/<id>/documentos/novo`): a published template,
 * optionally tied to a visit and a procedure (the templates linked to that procedure come first)
 * and to the professional who signs. The server fills the variables, freezes the text and renders
 * the PDF/A; the new document then opens in place of this sheet, ready to be sent for signature.
 */
export function IssueDocumentSheet({ mode, patientId }: { mode: 'intercepted' | 'page'; patientId: string }) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref={`/pacientes/${patientId}?aba=documentos`}
      size="lg"
      title={t('documents.issue.title')}
      description={t('documents.issue.hint')}
    >
      <IssueForm patientId={patientId} />
    </RouteSheet>
  );
}

const NONE = '__none__';

function IssueForm({ patientId }: { patientId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const fmt = useFmt();
  const [sessionId, setSessionId] = useState<string>(NONE);
  const [procedureId, setProcedureId] = useState<string>(NONE);
  const [options, setOptions] = useState<IssueOptions | null>(null);
  const [templateId, setTemplateId] = useState<string>('');
  const [professionalId, setProfessionalId] = useState<string>(NONE);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);

  const load = useCallback(
    (session: string, procedure: string) =>
      call((api) =>
        api.GET('/documents/options', {
          params: {
            query: {
              patientId,
              ...(session !== NONE ? { sessionId: session } : {}),
              ...(procedure !== NONE ? { procedureId: procedure } : {}),
            },
          },
        }),
      ).then(
        (o) => {
          setOptions(o);
          setTemplateId((cur) =>
            cur && o.templates.some((x) => x.id === cur) ? cur : (o.templates[0]?.id ?? ''),
          );
          setProfessionalId((cur) => (cur !== NONE ? cur : (o.defaultProfessionalId ?? NONE)));
        },
        () => setFailed(true),
      ),
    [call, patientId],
  );
  useEffect(() => void load(sessionId, procedureId), [load, sessionId, procedureId]);

  if (failed) return <p role="alert">{t('documents.issue.loadFailed')}</p>;
  if (!options) return <Skeleton height={320} />;

  if (options.templates.length === 0) {
    return (
      <EmptyState
        size="roomy"
        title={t('documents.issue.noTemplates')}
        action={
          can('documents.template.read') ? (
            <Button href="/documentos/modelos" variant="ghost">
              {t('documents.issue.openTemplates')}
            </Button>
          ) : undefined
        }
      />
    );
  }

  const template = options.templates.find((x) => x.id === templateId);
  const variableLabel = (v: string) =>
    (TEMPLATE_VARIABLES as readonly string[]).includes(v) ? t(`documents.variable.${v}` as MessageKey) : v;

  const submit = async () => {
    if (!template) return;
    setBusy(true);
    setMissing([]);
    try {
      const doc = await call((api) =>
        api.POST('/documents', {
          body: {
            patientId,
            templateId: template.id,
            ...(sessionId !== NONE ? { sessionId } : {}),
            ...(procedureId !== NONE ? { procedureId } : {}),
            ...(professionalId !== NONE ? { professionalId } : {}),
          },
        }),
      );
      toast.success(t('documents.issue.done'));
      // The new document opens in place of this sheet (closing it returns to the record).
      router.replace(`/pacientes/${patientId}/documentos/${doc.id}?aba=documentos`, { scroll: false });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'validation_failed' && Array.isArray(e.details.missing))
        setMissing(e.details.missing as string[]);
      else toast.error(e instanceof ApiError ? e.message : undefined);
      setBusy(false);
    }
  };

  const signers = template
    ? [
        template.requiresPatientSignature ? t('documents.signer.patient') : null,
        template.requiresProfessionalSignature ? t('documents.signer.professional') : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <form
      className="doc-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="doc-form__row">
        <Field label={t('documents.issue.session')} optional>
          <Select
            value={sessionId}
            onValueChange={(v) => {
              setSessionId(v);
              const s = options.sessions.find((x) => x.id === v);
              if (s?.procedureId) setProcedureId(s.procedureId);
              if (s?.professionalId) setProfessionalId(s.professionalId);
            }}
            options={[
              { value: NONE, label: t('documents.issue.noSession') },
              ...options.sessions.map((s) => ({
                value: s.id,
                label: fmt.dateTime(s.startsAt),
                description: [s.procedureName, s.professionalName].filter(Boolean).join(' · '),
              })),
            ]}
          />
        </Field>
        <Field label={t('documents.issue.procedure')} optional>
          <Select
            value={procedureId}
            onValueChange={setProcedureId}
            options={[
              { value: NONE, label: t('documents.issue.noProcedure') },
              ...options.procedures.map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
        </Field>
      </div>
      <Field label={t('documents.issue.template')} required>
        <RadioCardGroup
          value={templateId}
          onValueChange={setTemplateId}
          options={options.templates.map((x) => ({
            value: x.id,
            title: x.name,
            description: `${t(`documents.kind.${x.kind}`)} · ${t('documents.templates.version', { n: x.publishedNumber })}`,
            aside: x.suggested ? (
              <Pill size="sm" tone="ok">
                {t('documents.issue.suggested')}
              </Pill>
            ) : undefined,
          }))}
        />
      </Field>
      {template && (
        <p className="muted small">
          {t('documents.issue.signers', { list: signers || t('documents.signer.none') })}
        </p>
      )}
      <Field
        label={t('documents.issue.professional')}
        hint={t('documents.issue.professionalHint')}
        optional={!template?.requiresProfessionalSignature}
      >
        <Select
          value={professionalId}
          onValueChange={setProfessionalId}
          options={[
            { value: NONE, label: t('documents.issue.noProfessional') },
            ...options.professionals.map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
      </Field>
      {missing.length > 0 && (
        <p className="doc-alert" role="alert">
          {t('documents.issue.missing', { fields: missing.map(variableLabel).join(', ') })}
        </p>
      )}
      <div className="doc-form__actions">
        <Button type="submit" variant="nacre" loading={busy} disabled={!template}>
          {t('documents.issue.submit')}
        </Button>
      </div>
    </form>
  );
}
