'use client';

import { ApiError } from '@af/sdk';
import {
  Button,
  Checkbox,
  Eyebrow,
  Field,
  Pill,
  Select,
  Skeleton,
  Textarea,
  TextInput,
  ToggleRow,
  useToast,
} from '@af/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { MessageKey } from '@/i18n';
import { ReasonModal } from '../founder/ReasonModal';
import {
  emptyBlock,
  moveBlock,
  templateTexts,
  toApiBlocks,
  toEditable,
  unknownVariables,
  type EditableBlock,
} from './status';
import {
  BLOCK_KINDS,
  TEMPLATE_KINDS,
  TEMPLATE_VARIABLES,
  type TemplateDetail,
  type TemplateKind,
  type TemplateList,
} from './types';
import './documents.css';

/**
 * A document template (`/documentos/modelos/<id>`, or `/documentos/modelos/novo`): its settings
 * (who signs, the consents recorded when signed), its text in blocks with `{{variables}}`, the
 * procedures it is offered for, and its versions. Saving keeps a draft; publishing freezes the
 * draft as the next version (documents already issued keep the version they were issued from).
 */
export function TemplateSheet({
  mode,
  templateId,
}: {
  mode: 'intercepted' | 'page';
  templateId: string | null;
}) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/documentos/modelos"
      size="xl"
      title={templateId ? t('documents.template.title') : t('documents.template.newTitle')}
      description={t('documents.template.hint')}
    >
      <TemplateEditor templateId={templateId} />
    </RouteSheet>
  );
}

interface Settings {
  name: string;
  kind: TemplateKind;
  description: string;
  consentPurposes: string[];
  requiresPatientSignature: boolean;
  requiresProfessionalSignature: boolean;
}

const settingsOf = (d: TemplateDetail): Settings => ({
  name: d.name,
  kind: d.kind,
  description: d.description ?? '',
  consentPurposes: d.consentPurposes,
  requiresPatientSignature: d.requiresPatientSignature,
  requiresProfessionalSignature: d.requiresProfessionalSignature,
});

const NEW_SETTINGS: Settings = {
  name: '',
  kind: 'consent',
  description: '',
  consentPurposes: ['treatment'],
  requiresPatientSignature: true,
  requiresProfessionalSignature: false,
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const NONE = '__none__';

function TemplateEditor({ templateId }: { templateId: string | null }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const overlay = useOverlay();
  const router = useRouter();
  const [detail, setDetail] = useState<TemplateDetail | null>(null);
  const [catalog, setCatalog] = useState<TemplateList | null>(null);
  const [procedures, setProcedures] = useState<{ id: string; name: string; category: string }[] | null>(null);
  const [settings, setSettings] = useState<Settings>(NEW_SETTINGS);
  const [title, setTitle] = useState('');
  const [blocks, setBlocks] = useState<EditableBlock[]>([emptyBlock()]);
  const [linked, setLinked] = useState<string[]>([]);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const focus = useRef<{ key: string; start: number; end: number } | null>(null);

  const apply = useCallback((d: TemplateDetail) => {
    setDetail(d);
    setSettings(settingsOf(d));
    const v = d.draft ?? d.published;
    setTitle(v?.title ?? '');
    setBlocks(v ? toEditable(v.blocks) : [emptyBlock()]);
    setLinked(d.procedureIds);
  }, []);

  useEffect(() => {
    void call((api) => api.GET('/documents/templates', { params: { query: {} } })).then(setCatalog, () =>
      setCatalog(null),
    );
    void call((api) => api.GET('/procedures', { params: { query: {} } })).then(
      (r) => setProcedures(r.items.filter((p) => p.active)),
      () => setProcedures(null),
    );
    if (templateId) {
      void call((api) =>
        api.GET('/documents/templates/{templateId}', { params: { path: { templateId } } }),
      ).then(apply, () => setMissing(true));
    }
  }, [call, templateId, apply]);

  if (missing) return <p role="alert">{t('documents.template.notFound')}</p>;
  if (templateId && !detail) return <Skeleton height={480} />;

  const manage = can('documents.template.manage');
  const editable = manage && !detail?.archived;
  const base = detail ? (detail.draft ?? detail.published) : null;
  const apiBlocks = toApiBlocks(blocks);
  const contentChanged =
    !base ||
    base.title !== title.trim() ||
    !same(
      base.blocks.map((b) => ({
        kind: b.kind,
        ...(b.text !== undefined ? { text: b.text } : {}),
        ...(b.items ? { items: b.items } : {}),
      })),
      apiBlocks,
    );
  const settingsChanged = !detail || !same(settingsOf(detail), settings);
  const linksChanged = !detail || !same([...detail.procedureIds].sort(), [...linked].sort());
  const unknown = unknownVariables(templateTexts(title, blocks), TEMPLATE_VARIABLES);
  const contentValid = title.trim().length >= 2 && apiBlocks.length > 0 && unknown.length === 0;
  const settingsValid =
    settings.name.trim().length >= 2 &&
    (settings.requiresPatientSignature ||
      settings.requiresProfessionalSignature ||
      settings.kind === 'other');
  const nextNumber = detail?.draft?.number ?? (detail?.published ? detail.published.number + 1 : 1);

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'validation_failed') {
      const vars = Array.isArray(e.details.variables) ? (e.details.variables as string[]) : [];
      setError(vars.length ? t('documents.template.unknownVariable', { list: vars.join(', ') }) : e.message);
    } else setError(e instanceof ApiError ? e.message : t('documents.template.failed'));
  };

  const settingsBody = () => ({
    name: settings.name.trim(),
    kind: settings.kind,
    description: settings.description.trim() || null,
    consentPurposes: settings.consentPurposes,
    requiresPatientSignature: settings.requiresPatientSignature,
    requiresProfessionalSignature: settings.requiresProfessionalSignature,
  });

  /** Saves what changed; returns the detail after the saves. */
  const saveAll = async (id: string, current: TemplateDetail): Promise<TemplateDetail> => {
    let d = current;
    if (settingsChanged)
      d = await call((api) =>
        api.PATCH('/documents/templates/{templateId}', {
          params: { path: { templateId: id } },
          body: settingsBody(),
        }),
      );
    if (contentChanged)
      d = await call((api) =>
        api.PUT('/documents/templates/{templateId}/draft', {
          params: { path: { templateId: id } },
          body: { title: title.trim(), blocks: apiBlocks },
        }),
      );
    if (linksChanged)
      d = await call((api) =>
        api.PUT('/documents/templates/{templateId}/procedures', {
          params: { path: { templateId: id } },
          body: { procedureIds: linked },
        }),
      );
    return d;
  };

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      fail(e);
      setBusy(null);
    }
  };

  const create = () =>
    act('create', async () => {
      const d = await call((api) =>
        api.POST('/documents/templates', {
          body: { ...settingsBody(), title: title.trim(), blocks: apiBlocks },
        }),
      );
      if (linked.length)
        await call((api) =>
          api.PUT('/documents/templates/{templateId}/procedures', {
            params: { path: { templateId: d.id } },
            body: { procedureIds: linked },
          }),
        );
      toast.success(t('documents.template.created'));
      // The new template opens in place of this sheet, ready to be reviewed and published.
      router.replace(`/documentos/modelos/${d.id}`, { scroll: false });
    });

  const save = () =>
    act('save', async () => {
      await saveAll(detail!.id, detail!);
      overlay.closeAfterSave();
    });

  const publish = () =>
    act('publish', async () => {
      const d = await saveAll(detail!.id, detail!);
      if (!d.draft) throw new Error('no draft');
      await call((api) =>
        api.POST('/documents/templates/{templateId}/publish', {
          params: { path: { templateId: d.id } },
          body: { contentHash: d.draft!.contentHash },
        }),
      );
      overlay.closeAfterSave(t('documents.template.published', { n: d.draft.number }));
    });

  const discard = () =>
    act('discard', async () => {
      await call((api) =>
        api.POST('/documents/templates/{templateId}/draft/discard', {
          params: { path: { templateId: detail!.id } },
          body: {},
        }),
      );
      overlay.closeAfterSave(t('documents.template.discarded'));
    });

  const restore = () =>
    act('restore', async () => {
      await call((api) =>
        api.POST('/documents/templates/{templateId}/restore', {
          params: { path: { templateId: detail!.id } },
          body: {},
        }),
      );
      overlay.closeAfterSave(t('documents.template.restored'));
    });

  const copyFrom = (id: string) => {
    if (id === NONE) return;
    void call((api) =>
      api.GET('/documents/templates/{templateId}', { params: { path: { templateId: id } } }),
    ).then((src) => {
      const v = src.published ?? src.draft;
      if (!v) return;
      setTitle(v.title);
      setBlocks(toEditable(v.blocks));
      setSettings((s) => ({
        ...s,
        kind: src.kind,
        consentPurposes: src.consentPurposes,
        requiresPatientSignature: src.requiresPatientSignature,
        requiresProfessionalSignature: src.requiresProfessionalSignature,
      }));
    });
  };

  const insertVariable = (v: string) => {
    const token = `{{${v}}}`;
    const f = focus.current;
    if (!f || f.key === 'title') {
      const at = f ? f : { start: title.length, end: title.length };
      setTitle(title.slice(0, at.start) + token + title.slice(at.end));
      return;
    }
    setBlocks(
      blocks.map((b) =>
        b.key === f.key ? { ...b, text: b.text.slice(0, f.start) + token + b.text.slice(f.end) } : b,
      ),
    );
    focus.current = { ...f, start: f.start + token.length, end: f.start + token.length };
  };
  // Where a variable goes: the caret of the last field used (its key is in data-field).
  const remember = (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
    focus.current = {
      key: e.currentTarget.dataset.field ?? 'title',
      start: e.currentTarget.selectionStart ?? 0,
      end: e.currentTarget.selectionEnd ?? 0,
    };
  };

  const setBlock = (key: string, patch: Partial<EditableBlock>) =>
    setBlocks(blocks.map((b) => (b.key === key ? { ...b, ...patch } : b)));
  const purposes = catalog?.purposes ?? [];
  const others = (catalog?.items ?? []).filter((x) => x.id !== templateId);

  return (
    <div className="doc-form">
      {detail && (
        <div className="doc-row__pills">
          {detail.published ? (
            <Pill tone="ok">{t('documents.templates.version', { n: detail.published.number })}</Pill>
          ) : (
            <Pill tone="line">{t('documents.templates.unpublished')}</Pill>
          )}
          {detail.draft && (
            <Pill tone="warn">{t('documents.template.draftPill', { n: detail.draft.number })}</Pill>
          )}
          {detail.archived && <Pill tone="line">{t('documents.status.archived')}</Pill>}
        </div>
      )}
      {!manage && <p className="muted small">{t('documents.template.readOnly')}</p>}

      <fieldset className="doc-fieldset" disabled={!editable}>
        <legend>{t('documents.template.settings')}</legend>
        {!templateId && others.length > 0 && (
          <Field label={t('documents.template.copyFrom')} optional>
            <Select
              defaultValue={NONE}
              onValueChange={copyFrom}
              options={[
                { value: NONE, label: t('documents.template.copyNone') },
                ...others.map((x) => ({ value: x.id, label: x.name })),
              ]}
            />
          </Field>
        )}
        <div className="doc-form__row">
          <Field label={t('documents.template.name')} required>
            <TextInput
              value={settings.name}
              maxLength={160}
              onChange={(e) => setSettings({ ...settings, name: e.target.value })}
            />
          </Field>
          <Field label={t('documents.template.kind')}>
            <Select
              value={settings.kind}
              onValueChange={(v) => setSettings({ ...settings, kind: v })}
              options={TEMPLATE_KINDS.map((k) => ({ value: k, label: t(`documents.kind.${k}`) }))}
            />
          </Field>
        </div>
        <Field label={t('documents.template.description')} optional>
          <TextInput
            value={settings.description}
            maxLength={500}
            onChange={(e) => setSettings({ ...settings, description: e.target.value })}
          />
        </Field>
        <ToggleRow
          label={t('documents.template.patientSigns')}
          description={t('documents.template.patientSignsHint')}
          checked={settings.requiresPatientSignature}
          onCheckedChange={(v) => setSettings({ ...settings, requiresPatientSignature: v })}
        />
        <ToggleRow
          label={t('documents.template.professionalSigns')}
          description={t('documents.template.professionalSignsHint')}
          checked={settings.requiresProfessionalSignature}
          onCheckedChange={(v) => setSettings({ ...settings, requiresProfessionalSignature: v })}
        />
        {!settingsValid && settings.name.trim().length >= 2 && (
          <p className="doc-alert">{t('documents.template.signerRequired')}</p>
        )}
        {settings.requiresPatientSignature && purposes.length > 0 && (
          <div className="doc-stack">
            <Eyebrow>{t('documents.template.purposes')}</Eyebrow>
            <p className="muted small">{t('documents.template.purposesHint')}</p>
            <div className="doc-checks">
              {purposes.map((p) => (
                <Checkbox
                  key={p.key}
                  label={p.label}
                  checked={settings.consentPurposes.includes(p.key)}
                  onCheckedChange={(on) =>
                    setSettings({
                      ...settings,
                      consentPurposes: on
                        ? [...settings.consentPurposes, p.key]
                        : settings.consentPurposes.filter((x) => x !== p.key),
                    })
                  }
                />
              ))}
            </div>
          </div>
        )}
      </fieldset>

      <fieldset className="doc-fieldset" disabled={!editable}>
        <legend>{t('documents.template.content')}</legend>
        <p className="muted small">
          {detail?.draft
            ? t('documents.template.editingDraft', { n: detail.draft.number })
            : detail?.published
              ? t('documents.template.editingPublished', { n: detail.published.number, next: nextNumber })
              : t('documents.template.contentHint')}
        </p>
        <div className="doc-variables" role="group" aria-label={t('documents.template.variables')}>
          <span className="small">{t('documents.template.variables')}</span>
          {TEMPLATE_VARIABLES.map((v) => (
            <button
              key={v}
              type="button"
              className="doc-chip"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertVariable(v)}
              title={`{{${v}}}`}
            >
              {t(`documents.variable.${v}` as MessageKey)}
            </button>
          ))}
        </div>
        <Field label={t('documents.template.docTitle')} required>
          <TextInput
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            data-field="title"
            onSelect={remember}
            onFocus={remember}
          />
        </Field>
        <ol className="doc-blocks">
          {blocks.map((b, i) => (
            <li key={b.key} className="doc-block">
              <div className="doc-block__head">
                <Select
                  size="sm"
                  aria-label={t('documents.template.blockKind')}
                  value={b.kind}
                  onValueChange={(v) => setBlock(b.key, { kind: v })}
                  options={BLOCK_KINDS.map((k) => ({ value: k, label: t(`documents.template.block.${k}`) }))}
                />
                <span className="doc-block__tools">
                  <Button
                    type="button"
                    size="sm"
                    variant="quiet"
                    disabled={i === 0}
                    onClick={() => setBlocks(moveBlock(blocks, i, -1))}
                    aria-label={t('documents.template.moveUp')}
                  >
                    ↑
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="quiet"
                    disabled={i === blocks.length - 1}
                    onClick={() => setBlocks(moveBlock(blocks, i, 1))}
                    aria-label={t('documents.template.moveDown')}
                  >
                    ↓
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="quiet"
                    disabled={blocks.length === 1}
                    onClick={() => setBlocks(blocks.filter((x) => x.key !== b.key))}
                  >
                    {t('documents.template.removeBlock')}
                  </Button>
                </span>
              </div>
              <Textarea
                autoGrow
                aria-label={t('documents.template.blockText', { n: i + 1 })}
                value={b.text}
                placeholder={b.kind === 'bullets' ? t('documents.template.bulletsHint') : undefined}
                onChange={(e) => setBlock(b.key, { text: e.target.value })}
                data-field={b.key}
                onSelect={remember}
                onFocus={remember}
              />
            </li>
          ))}
        </ol>
        <div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setBlocks([...blocks, emptyBlock()])}
          >
            {t('documents.template.addBlock')}
          </Button>
        </div>
        {unknown.length > 0 && (
          <p className="doc-alert">{t('documents.template.unknownVariable', { list: unknown.join(', ') })}</p>
        )}
      </fieldset>

      {procedures && (
        <fieldset className="doc-fieldset" disabled={!editable}>
          <legend>{t('documents.template.proceduresTitle')}</legend>
          <p className="muted small">{t('documents.template.proceduresHint')}</p>
          {procedures.length === 0 ? (
            <p className="muted small">{t('documents.template.noProcedures')}</p>
          ) : (
            <div className="doc-checks">
              {procedures.map((p) => (
                <Checkbox
                  key={p.id}
                  label={p.name}
                  checked={linked.includes(p.id)}
                  onCheckedChange={(on) =>
                    setLinked(on ? [...linked, p.id] : linked.filter((x) => x !== p.id))
                  }
                />
              ))}
            </div>
          )}
        </fieldset>
      )}

      {error && (
        <p className="doc-alert" role="alert">
          {error}
        </p>
      )}

      {manage && (
        <div className="doc-form__actions">
          {!detail ? (
            <Button
              variant="nacre"
              loading={busy === 'create'}
              disabled={!settingsValid || !contentValid}
              onClick={() => void create()}
            >
              {t('documents.template.create')}
            </Button>
          ) : detail.archived ? (
            <Button variant="ghost" loading={busy === 'restore'} onClick={() => void restore()}>
              {t('documents.template.restore')}
            </Button>
          ) : (
            <>
              <Button variant="danger" onClick={() => setArchiving(true)}>
                {t('documents.template.archive')}
              </Button>
              {detail.draft && (
                <Button variant="ghost" loading={busy === 'discard'} onClick={() => void discard()}>
                  {t('documents.template.discard')}
                </Button>
              )}
              <Button
                variant="ghost"
                loading={busy === 'save'}
                disabled={
                  !(settingsChanged || contentChanged || linksChanged) || !settingsValid || !contentValid
                }
                onClick={() => void save()}
              >
                {t('documents.template.save')}
              </Button>
              <Button
                variant="nacre"
                loading={busy === 'publish'}
                disabled={!(detail.draft || contentChanged) || !settingsValid || !contentValid}
                onClick={() => void publish()}
              >
                {t('documents.template.publish', { n: nextNumber })}
              </Button>
            </>
          )}
        </div>
      )}
      {detail && !detail.archived && manage && (
        <p className="muted small">{t('documents.template.publishHint')}</p>
      )}

      {detail && (
        <ReasonModal
          open={archiving}
          onOpenChange={setArchiving}
          title={t('documents.template.archiveTitle')}
          description={t('documents.template.archiveBody')}
          confirmLabel={t('documents.template.archive')}
          danger
          onConfirm={async (reason) => {
            await call((api) =>
              api.POST('/documents/templates/{templateId}/archive', {
                params: { path: { templateId: detail.id } },
                body: { reason },
              }),
            );
            setArchiving(false);
            overlay.closeAfterSave(t('documents.template.archived'));
          }}
        />
      )}
    </div>
  );
}
