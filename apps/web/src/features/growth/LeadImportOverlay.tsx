'use client';

import { Button, DataTable, EmptyState, Field, Pill, Select, TextInput, Textarea } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, useFmt } from '../founder/shared';
import { Notice } from '../network/Notice';
import { batches, leadBody, parseLeadCsv, type CsvLead, type LeadField, type ParsedCsv } from './leadCsv';
import './growth.css';

type Verdict = { kind: 'new' } | { kind: 'duplicate' } | { kind: 'error'; field: string | null; message: string | null; code: string } | { kind: 'local' };
interface Checked {
  readonly row: CsvLead;
  readonly verdict: Verdict;
}

const FIELD_LABEL: Record<LeadField, MessageKey> = {
  name: 'growth.import.col.name',
  email: 'growth.import.col.email',
  phone: 'growth.import.col.phone',
  clinicName: 'growth.import.col.clinic',
  profession: 'growth.import.col.profession',
  countryCode: 'growth.import.col.country',
};
const PROBLEM: Record<string, MessageKey> = {
  required: 'growth.import.err.required',
  too_short: 'growth.import.err.tooShort',
  too_long: 'growth.import.err.tooLong',
  email: 'growth.import.err.email',
  country: 'growth.import.err.country',
  'validation.email': 'growth.import.err.email',
  'validation.phone': 'growth.import.err.phone',
};

/**
 * /founder/agentes/leads/importar — leads from a spreadsheet (CSV): the file is read in the
 * browser, every row is checked by the server's dry run exactly as the import will, and the
 * preview shows what will be created, what already exists and what is wrong (with the line), before
 * anything is written.
 */
export function LeadImportOverlay({ mode, agents }: { mode: 'intercepted' | 'page'; agents: readonly { userId: string; name: string }[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const search = useSearchParams();
  const qs = search.toString();
  const input = useRef<HTMLInputElement>(null);
  const [country, setCountry] = useState('BR');
  const [owner, setOwner] = useState<string>('auto');
  const [fileName, setFileName] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedCsv | null>(null);
  const [checked, setChecked] = useState<Checked[] | null>(null);
  const [busy, setBusy] = useState<'check' | 'import' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const ownerBody = owner === 'auto' ? {} : { ownerUserId: owner === 'none' ? null : owner };

  const read = (next: string, defaultCountry: string) => {
    setText(next);
    setParsed(parseLeadCsv(next, defaultCountry));
    setChecked(null);
    setError(null);
  };
  const pick = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setFileName(f.name);
    read(await f.text(), country);
  };

  /** Sends the rows that passed the browser's checks: a dry run (preview) or the import. */
  const send = async (dryRun: boolean) => {
    if (!parsed) return null;
    const sendable = parsed.rows.filter((r) => r.problems.length === 0);
    const verdicts = new Map<number, Verdict>();
    let created = 0;
    let skipped = 0;
    for (const chunk of batches(sendable)) {
      const r = await call((api) => api.POST('/founder/leads/import', { body: { dryRun, leads: chunk.map(leadBody), ...ownerBody } }));
      created += r.created;
      skipped += r.skipped;
      const dup = new Set(r.duplicates);
      const errs = new Map(r.errors.map((e) => [e.index, e]));
      chunk.forEach((row, i) => {
        const e = errs.get(i);
        verdicts.set(row.line, e ? { kind: 'error', field: e.field, message: e.message, code: e.code } : dup.has(i) ? { kind: 'duplicate' } : { kind: 'new' });
      });
    }
    return { created, skipped, list: parsed.rows.map((row) => ({ row, verdict: verdicts.get(row.line) ?? ({ kind: 'local' } as const) })) };
  };

  const check = async () => {
    setBusy('check');
    setError(null);
    try {
      const r = await send(true);
      if (r) setChecked(r.list);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  const runImport = async (overlay: { closeAfterSave: (m?: string) => void }) => {
    setBusy('import');
    setError(null);
    try {
      const r = await send(false);
      if (r) overlay.closeAfterSave(t('growth.import.done', { created: fmt.int(r.created), skipped: fmt.int(r.skipped) }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const counts = checked && {
    created: checked.filter((c) => c.verdict.kind === 'new').length,
    duplicates: checked.filter((c) => c.verdict.kind === 'duplicate').length,
    errors: checked.filter((c) => c.verdict.kind === 'error' || c.verdict.kind === 'local').length,
  };
  const problemsOf = (c: Checked): string => {
    if (c.verdict.kind === 'error') {
      const field = c.verdict.field && c.verdict.field in FIELD_LABEL ? t(FIELD_LABEL[c.verdict.field as LeadField]) : null;
      const what = t(PROBLEM[c.verdict.message ?? ''] ?? 'growth.import.err.invalid');
      return field ? `${field}: ${what}` : what;
    }
    return c.row.problems.map((p) => `${t(FIELD_LABEL[p.field])}: ${t(PROBLEM[p.code] ?? 'growth.import.err.invalid')}`).join(' · ');
  };
  const rows: Checked[] = checked ?? parsed?.rows.map((row) => ({ row, verdict: row.problems.length ? { kind: 'local' } : { kind: 'new' } })) ?? [];

  return (
    <RouteSheet
      mode={mode}
      parentHref={`/founder/agentes/leads${qs ? `?${qs}` : ''}`}
      size="xl"
      eyebrow={t('growth.leads.title')}
      title={t('growth.import.title')}
      description={t('growth.import.body')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              {!checked ? (
                <Button loading={busy === 'check'} disabled={!parsed || !!parsed.error || !parsed.rows.some((r) => r.problems.length === 0)} onClick={() => void check()}>
                  {t('growth.import.check')}
                </Button>
              ) : (
                <Button loading={busy === 'import'} disabled={!counts?.created} onClick={() => void runImport(overlay)}>
                  {t('growth.import.run', { n: fmt.int(counts?.created ?? 0) })}
                </Button>
              )}
            </>
          )}
        </WithOverlay>
      }
    >
      <div className="stack stack--lg">
        <div className="founder-fields">
          <Field label={t('growth.import.file')} hint={fileName ?? t('growth.import.fileHint')}>
            <div className="growth-toolbar">
              <input ref={input} type="file" accept=".csv,text/csv" className="visually-hidden" tabIndex={-1} aria-hidden onChange={(e) => void pick(e.target.files)} />
              <Button variant="ghost" onClick={() => input.current?.click()}>
                {t('growth.import.choose')}
              </Button>
            </div>
          </Field>
          <Field label={t('growth.import.defaultCountry')} hint={t('growth.import.defaultCountryHint')}>
            <TextInput
              value={country}
              maxLength={2}
              autoCapitalize="characters"
              onChange={(e) => {
                const c = e.target.value.toUpperCase();
                setCountry(c);
                if (text !== null) read(text, c);
              }}
            />
          </Field>
          <Field label={t('growth.import.owner')}>
            <Select
              value={owner}
              onValueChange={(v) => {
                setOwner(v);
                setChecked(null);
              }}
              options={[
                { value: 'auto', label: t('growth.import.ownerAuto') },
                { value: 'none', label: t('growth.leads.unassigned') },
                ...agents.map((a) => ({ value: a.userId, label: a.name })),
              ]}
            />
          </Field>
        </div>
        <Field label={t('growth.import.paste')} hint={t('growth.import.pasteHint')}>
          <Textarea rows={4} value={text ?? ''} spellCheck={false} onChange={(e) => read(e.target.value, country)} />
        </Field>
        {parsed?.error && <Notice tone="danger">{t(`growth.import.fileError.${parsed.error}` as MessageKey)}</Notice>}
        {parsed && parsed.ignoredColumns.length > 0 && <p className="muted small">{t('growth.import.ignored', { columns: parsed.ignoredColumns.join(', ') })}</p>}
        {counts && (
          <Notice tone={counts.errors ? 'warn' : 'ok'} title={t('growth.import.previewTitle')}>
            {t('growth.import.summary', { created: fmt.int(counts.created), duplicates: fmt.int(counts.duplicates), errors: fmt.int(counts.errors) })}
          </Notice>
        )}
        {parsed && !parsed.error && (
          <DataTable<Checked>
            caption={t('growth.import.preview')}
            rows={rows}
            rowKey={(c) => String(c.row.line)}
            empty={<EmptyState size="compact" description={t('growth.import.noRows')} />}
            columns={[
              { key: 'line', header: t('growth.import.col.line'), numeric: true, cell: (c) => fmt.int(c.row.line) },
              { key: 'name', header: t('growth.import.col.name'), cell: (c) => c.row.name || '—' },
              { key: 'email', header: t('growth.import.col.email'), hideOnMobile: true, cell: (c) => c.row.email ?? '—' },
              { key: 'phone', header: t('growth.import.col.phone'), hideOnMobile: true, cell: (c) => c.row.phone ?? '—' },
              { key: 'country', header: t('growth.import.col.country'), cell: (c) => c.row.countryCode },
              {
                key: 'status',
                header: t('payments.col.status'),
                cell: (c) =>
                  c.verdict.kind === 'local' || c.verdict.kind === 'error' ? (
                    <span className="founder-cell-stack">
                      <Pill size="sm" tone="err">
                        {t('growth.import.status.error')}
                      </Pill>
                      <span className="small">{problemsOf(c)}</span>
                    </span>
                  ) : c.verdict.kind === 'duplicate' ? (
                    <Pill size="sm" tone="line">
                      {t('growth.import.status.duplicate')}
                    </Pill>
                  ) : (
                    <Pill size="sm" tone={checked ? 'ok' : 'neutral'}>
                      {checked ? t('growth.import.status.new') : t('growth.import.status.toCheck')}
                    </Pill>
                  ),
              },
            ]}
          />
        )}
        <ActionError error={error} />
      </div>
    </RouteSheet>
  );
}
