'use client';

import { ApiError } from '@af/sdk';
import {
  Button,
  Card,
  Eyebrow,
  Field,
  MetricRow,
  Pill,
  RadioCardGroup,
  Select,
  Skeleton,
  useToast,
} from '@af/ui';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { MessageKey, TFunction } from '@/i18n';
import { ReasonModal } from '../founder/ReasonModal';
import { useFmt } from '../founder/shared';
import { documentStatus, downloadName, requestTone } from './status';
import type { DocumentDetail, DocumentRequest, EvidenceList, Verification } from './types';
import './documents.css';

/**
 * A document over the patient record (`/pacientes/<id>/documentos/<docId>`): its content and
 * facts, the patient's signature (send the link by WhatsApp or e-mail, follow it, cancel it, see
 * the recorded evidence), the professional's ICP-Brasil signature through the chosen PSC, the
 * signatures found in the file, downloads, archiving and restoring.
 */
export function DocumentSheet({
  mode,
  patientId,
  documentId,
}: {
  mode: 'intercepted' | 'page';
  patientId: string;
  documentId: string;
}) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref={`/pacientes/${patientId}?aba=documentos`}
      size="xl"
      title={t('documents.doc.title')}
    >
      <DocumentBody documentId={documentId} />
    </RouteSheet>
  );
}

const reasonText = (t: TFunction, e: unknown): string | undefined => {
  if (!(e instanceof ApiError)) return undefined;
  const reason = typeof e.details.reason === 'string' ? e.details.reason : null;
  if (e.code === 'conflict' && reason === 'pending_request') return t('documents.err.pendingRequest');
  if (e.code === 'channel_not_connected') return t('documents.err.whatsappUnavailable');
  if (e.code === 'invalid_state' && reason === 'patient_archived') return t('documents.err.patientArchived');
  if (e.code === 'signature_not_configured')
    return reason === 'icp_not_configured'
      ? t('documents.proSig.notConfigured')
      : t('documents.patientSig.sealMissing');
  return e.message;
};

/** Starts a file download from a same-origin signed URL. */
function saveFile(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = downloadName(name);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function DocumentBody({ documentId }: { documentId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const overlay = useOverlay();
  const fmt = useFmt();
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [modal, setModal] = useState<'archive' | 'cancel' | null>(null);
  const [verification, setVerification] = useState<Verification | null>(null);
  const [evidence, setEvidence] = useState<EvidenceList | null>(null);

  const load = useCallback(
    () =>
      call((api) => api.GET('/documents/{documentId}', { params: { path: { documentId } } })).then(
        (d) => setDoc(d),
        () => setMissing(true),
      ),
    [call, documentId],
  );
  useEffect(() => void load(), [load]);

  if (missing) return <p role="alert">{t('documents.doc.notFound')}</p>;
  if (!doc) return <Skeleton height={480} />;

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error(reasonText(t, e));
    } finally {
      setBusy(null);
    }
  };

  const download = (revision: 'current' | 'original') =>
    run(`download-${revision}`, async () => {
      const r = await call((api) =>
        api.POST('/documents/{documentId}/download', {
          params: { path: { documentId } },
          body: { revision },
        }),
      );
      saveFile(r.url, r.fileName);
    });

  const verify = () =>
    run('verify', async () => {
      setVerification(
        await call((api) =>
          api.GET('/documents/{documentId}/verification', { params: { path: { documentId } } }),
        ),
      );
    });

  const showEvidence = () =>
    run('evidence', async () => {
      setEvidence(
        await call((api) =>
          api.GET('/documents/{documentId}/evidence', { params: { path: { documentId } } }),
        ),
      );
    });

  const restore = () =>
    run('restore', async () => {
      await call((api) =>
        api.POST('/documents/{documentId}/restore', { params: { path: { documentId } }, body: {} }),
      );
      overlay.closeAfterSave(t('documents.doc.restored'));
    });

  const st = documentStatus(doc);
  const pending = doc.requests.find((r) => r.status === 'pending') ?? null;
  const canArchive = can('documents.document.archive');

  return (
    <div className="doc-sheet">
      <header className="doc-sheet__head">
        <div>
          <p className="muted small">{t(`documents.kind.${doc.kind}`)}</p>
          <h2 className="af-title doc-sheet__title">{doc.title}</h2>
        </div>
        <Pill tone={st.tone} dot>
          {t(st.label)}
        </Pill>
      </header>
      {doc.archived && (
        <div className="doc-banner" role="status">
          <span>{t('documents.doc.archivedBanner', { reason: doc.deletionReason ?? '—' })}</span>
          {canArchive && (
            <Button size="sm" variant="ghost" loading={busy === 'restore'} onClick={() => void restore()}>
              {t('documents.doc.restore')}
            </Button>
          )}
        </div>
      )}

      <div className="doc-sheet__grid">
        <div className="doc-sheet__main">
          <PatientSignature
            doc={doc}
            pending={pending}
            reload={load}
            busy={busy}
            run={run}
            onCancel={() => setModal('cancel')}
            onEvidence={showEvidence}
            evidence={evidence}
          />
          <ProfessionalSignature doc={doc} />
          <Card eyebrow={t('documents.doc.content')}>
            <article className="doc-content" lang={doc.locale}>
              <p className="doc-content__org">{doc.content.header.name}</p>
              {doc.content.header.lines.map((l) => (
                <p key={l} className="muted small">
                  {l}
                </p>
              ))}
              <dl className="doc-facts">
                {doc.content.facts.map((f) => (
                  <div key={f.label}>
                    <dt>{f.label}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
              </dl>
              {doc.content.blocks.map((b, i) =>
                b.kind === 'heading' ? (
                  <h3 key={i}>{b.text}</h3>
                ) : b.kind === 'bullets' ? (
                  <ul key={i}>
                    {(b.items ?? []).map((it, j) => (
                      <li key={j}>{it}</li>
                    ))}
                  </ul>
                ) : (
                  <p key={i}>{b.text}</p>
                ),
              )}
              {doc.content.closing && <p className="doc-content__closing">{doc.content.closing}</p>}
            </article>
          </Card>
        </div>

        <aside className="doc-sheet__side">
          <Card eyebrow={t('documents.doc.facts')}>
            <div className="doc-metrics">
              {doc.template && (
                <MetricRow
                  label={t('documents.doc.template')}
                  value={`${doc.template.name}${doc.template.version ? ` · v${doc.template.version}` : ''}`}
                />
              )}
              {doc.procedure && <MetricRow label={t('documents.doc.procedure')} value={doc.procedure.name} />}
              {doc.professional && (
                <MetricRow label={t('documents.doc.professional')} value={doc.professional.name} />
              )}
              <MetricRow
                label={t('documents.doc.issued')}
                value={`${fmt.dateTime(doc.issuedAt)}${doc.issuedBy ? ` · ${doc.issuedBy.name}` : ''}`}
              />
              <MetricRow label={t('documents.doc.pages')} value={String(doc.pageCount)} />
              {doc.consentPurposes.length > 0 && (
                <MetricRow
                  label={t('documents.doc.consents')}
                  value={doc.consentPurposes
                    .map((p) => t(`patients.consent.purpose.${p}` as MessageKey))
                    .join(', ')}
                />
              )}
            </div>
            <p className="doc-hash" title={t('documents.doc.hash')}>
              SHA-256 {doc.sha256}
            </p>
          </Card>
          <Card eyebrow={t('documents.doc.file')}>
            <div className="doc-actions">
              <Button
                variant="primary"
                size="sm"
                loading={busy === 'download-current'}
                onClick={() => void download('current')}
              >
                {doc.status === 'issued' ? t('documents.doc.download') : t('documents.doc.downloadSigned')}
              </Button>
              {doc.sha256 !== doc.originalSha256 && (
                <Button
                  variant="ghost"
                  size="sm"
                  loading={busy === 'download-original'}
                  onClick={() => void download('original')}
                >
                  {t('documents.doc.downloadOriginal')}
                </Button>
              )}
              <Button variant="ghost" size="sm" loading={busy === 'verify'} onClick={() => void verify()}>
                {t('documents.doc.verify')}
              </Button>
            </div>
            {verification && <VerificationResult v={verification} />}
            {doc.signatures.length > 0 && (
              <ul className="doc-list doc-list--plain">
                {doc.signatures.map((s) => (
                  <li key={s.id} className="doc-sig">
                    <span className="doc-row__title">{s.signerName}</span>
                    <span className="muted small">
                      {t(`documents.sig.${s.kind}`)} · {fmt.dateTime(s.signedAt)}
                    </span>
                    <span className="muted small">{t(`documents.trust.${s.chainTrust}`)}</span>
                    {s.signerCpfHint && (
                      <span className="muted small">
                        {t('documents.proSig.cpf', { hint: s.signerCpfHint })}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {canArchive && !doc.archived && (
            <Button variant="danger" size="sm" onClick={() => setModal('archive')}>
              {t('documents.doc.archive')}
            </Button>
          )}
        </aside>
      </div>

      <ReasonModal
        open={modal === 'archive'}
        onOpenChange={(o) => !o && setModal(null)}
        title={t('documents.doc.archiveTitle')}
        description={t('documents.doc.archiveBody')}
        confirmLabel={t('documents.doc.archive')}
        danger
        onConfirm={async (reason) => {
          await call((api) =>
            api.POST('/documents/{documentId}/archive', {
              params: { path: { documentId } },
              body: { reason },
            }),
          );
          setModal(null);
          overlay.closeAfterSave(t('documents.doc.archived'));
        }}
      />
      <ReasonModal
        open={modal === 'cancel'}
        onOpenChange={(o) => !o && setModal(null)}
        title={t('documents.patientSig.cancelTitle')}
        description={t('documents.patientSig.cancelBody')}
        confirmLabel={t('documents.patientSig.cancel')}
        danger
        onConfirm={async (reason) => {
          await call((api) =>
            api.POST('/documents/{documentId}/signing-requests/{requestId}/cancel', {
              params: { path: { documentId, requestId: pending!.id } },
              body: { reason },
            }),
          );
          setModal(null);
          toast.success(t('documents.patientSig.cancelled'));
          await load();
        }}
      />
    </div>
  );
}

function VerificationResult({ v }: { v: Verification }) {
  const { t } = useApp();
  const valid = v.signatures.filter((s) => s.valid).length;
  return (
    <div className="doc-verify" role="status">
      <p className={v.intact && valid === v.signatures.length ? 'doc-verify__ok' : 'doc-verify__bad'}>
        {!v.intact
          ? t('documents.verify.broken')
          : v.signatures.length === 0
            ? t('documents.verify.none')
            : t('documents.verify.summary', {
                valid,
                n: v.signatures.length,
                expected: v.expectedSignatures,
              })}
      </p>
      <ol className="doc-verify__list">
        {v.signatures.map((s) => (
          <li key={s.index}>
            <Pill size="sm" tone={s.valid ? 'ok' : 'err'}>
              {s.valid ? t('documents.verify.valid') : t('documents.verify.invalid')}
            </Pill>{' '}
            {s.signer ?? '—'} ·{' '}
            {s.coversWholeFile ? t('documents.verify.covers') : t('documents.verify.earlier')}
            {s.reason && <span className="muted small"> · {s.reason}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

type Run = (key: string, fn: () => Promise<void>) => Promise<void>;

function PatientSignature({
  doc,
  pending,
  reload,
  busy,
  run,
  onCancel,
  onEvidence,
  evidence,
}: {
  doc: DocumentDetail;
  pending: DocumentRequest | null;
  reload: () => Promise<void>;
  busy: string | null;
  run: Run;
  onCancel: () => void;
  onEvidence: () => Promise<void>;
  evidence: EvidenceList | null;
}) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const fmt = useFmt();
  const [channel, setChannel] = useState<'whatsapp' | 'email'>('whatsapp');
  const [link, setLink] = useState<string | null>(null);
  const caps = doc.capabilities;

  if (caps.patientBlock === 'not_required') {
    return (
      <Card eyebrow={t('documents.patientSig.title')}>
        <p className="muted small">{t('documents.patientSig.notRequired')}</p>
      </Card>
    );
  }

  const send = (replacePending: boolean) =>
    run('send', async () => {
      const r = await call((api) =>
        api.POST('/documents/{documentId}/signing-requests', {
          params: { path: { documentId: doc.id } },
          body: { channel, replacePending },
        }),
      );
      setLink(r.signingUrl);
      toast.success(
        t('documents.patientSig.sent', {
          channel: t(`documents.channel.${r.request.deliveryChannel ?? r.request.channel}`),
        }),
      );
      await reload();
    });

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast.success(t('documents.patientSig.linkCopied'));
    } catch {
      toast.info(link);
    }
  };

  const canSend = can('documents.signature.request') && caps.canRequestPatientSignature && !doc.archived;
  const history = doc.requests.filter((r) => r.id !== pending?.id);

  return (
    <Card eyebrow={t('documents.patientSig.title')}>
      <div className="doc-stack">
        {doc.patientSignedAt ? (
          <p className="doc-ok">
            {t('documents.patientSig.signedOn', { date: fmt.dateTime(doc.patientSignedAt) })}
          </p>
        ) : !caps.seal.available ? (
          <p className="doc-alert" role="alert">
            {t('documents.patientSig.sealMissing')}
          </p>
        ) : null}

        {pending && <RequestLine r={pending} />}
        {pending && link && (
          <Button size="sm" variant="quiet" onClick={() => void copy()}>
            {t('documents.patientSig.copyLink')}
          </Button>
        )}

        {canSend && caps.seal.available && (
          <div className="doc-send">
            <Field label={t('documents.patientSig.channel')}>
              <RadioCardGroup
                value={channel}
                onValueChange={setChannel}
                columns={2}
                options={[
                  {
                    value: 'whatsapp',
                    title: t('documents.channel.whatsapp'),
                    description: t('documents.patientSig.whatsappHint'),
                  },
                  {
                    value: 'email',
                    title: t('documents.channel.email'),
                    description: t('documents.patientSig.emailHint'),
                  },
                ]}
              />
            </Field>
            <div className="doc-actions">
              <Button
                variant="nacre"
                size="sm"
                loading={busy === 'send'}
                onClick={() => void send(!!pending)}
              >
                {pending ? t('documents.patientSig.resend') : t('documents.patientSig.send')}
              </Button>
              {pending && (
                <Button variant="ghost" size="sm" onClick={onCancel}>
                  {t('documents.patientSig.cancel')}
                </Button>
              )}
            </div>
            {pending && <p className="muted small">{t('documents.patientSig.resendHint')}</p>}
          </div>
        )}

        {history.length > 0 && (
          <details className="doc-details">
            <summary>{t('documents.patientSig.history', { n: history.length })}</summary>
            <ul className="doc-list doc-list--plain">
              {history.map((r) => (
                <li key={r.id}>
                  <RequestLine r={r} />
                </li>
              ))}
            </ul>
          </details>
        )}

        {doc.patientSignedAt && can('documents.evidence.read') && (
          <div className="doc-stack">
            {!evidence && (
              <Button
                variant="ghost"
                size="sm"
                loading={busy === 'evidence'}
                onClick={() => void onEvidence()}
              >
                {t('documents.evidence.show')}
              </Button>
            )}
            {evidence?.items.map((e) => (
              <EvidenceView key={e.id} data={e.data} sha256={e.sha256} />
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

function RequestLine({ r }: { r: DocumentRequest }) {
  const { t } = useApp();
  const fmt = useFmt();
  const channel = t(`documents.channel.${r.deliveryChannel ?? r.channel}`);
  return (
    <div className="doc-request">
      <div className="doc-request__head">
        <Pill size="sm" tone={requestTone(r.status)}>
          {t(`documents.request.${r.status}`)}
        </Pill>
        <span className="small">
          {t('documents.patientSig.sentLine', {
            date: fmt.dateTime(r.sentAt),
            channel,
            by: r.sentBy?.name ?? '—',
          })}
        </span>
      </div>
      <ul className="doc-request__facts muted small">
        {r.status === 'pending' && (
          <li>{t('documents.patientSig.validUntil', { date: fmt.dateTime(r.expiresAt) })}</li>
        )}
        {r.openedAt && <li>{t('documents.patientSig.opened', { date: fmt.dateTime(r.openedAt) })}</li>}
        {r.codeSentAt && (
          <li>
            {t('documents.patientSig.codeSent', {
              date: fmt.dateTime(r.codeSentAt),
              to: r.codeDestinationHint ?? t(`documents.channel.${r.codeChannel ?? r.channel}`),
            })}
          </li>
        )}
        {(r.codesSent > 0 || r.failedAttempts > 0) && (
          <li>{t('documents.patientSig.attempts', { codes: r.codesSent, failed: r.failedAttempts })}</li>
        )}
        {r.signedAt && <li>{t('documents.patientSig.signedOn', { date: fmt.dateTime(r.signedAt) })}</li>}
        {r.cancelledAt && (
          <li>
            {t('documents.patientSig.cancelledOn', {
              date: fmt.dateTime(r.cancelledAt),
              reason: r.cancellationReason ?? '—',
            })}
          </li>
        )}
      </ul>
    </div>
  );
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

function EvidenceView({ data, sha256 }: { data: Record<string, unknown>; sha256: string }) {
  const { t } = useApp();
  const fmt = useFmt();
  const signer = obj(data.signer);
  const linkData = obj(data.link);
  const code = obj(data.code);
  const when = (v: unknown) => (str(v) ? fmt.dateTime(str(v)!) : '—');
  const ch = (v: unknown) => (str(v) ? t(`documents.channel.${str(v)}` as MessageKey) : '—');
  const rows: [MessageKey, string][] = [
    ['documents.evidence.signer', str(signer.name) ?? '—'],
    ['documents.evidence.signerDocument', str(signer.document) ?? '—'],
    ['documents.evidence.documentHash', str(data.documentSha256) ?? '—'],
    [
      'documents.evidence.linkSent',
      `${when(linkData.sentAt)} · ${ch(linkData.deliveryChannel ?? linkData.channel)}`,
    ],
    ['documents.evidence.opened', when(linkData.openedAt)],
    ['documents.evidence.codeSent', `${when(code.sentAt)} · ${str(code.destination) ?? ch(code.channel)}`],
    ['documents.evidence.codeVerified', when(code.verifiedAt)],
    [
      'documents.evidence.attempts',
      t('documents.patientSig.attempts', {
        codes: Number(code.codesSent ?? 0),
        failed: Number(code.failedAttempts ?? 0),
      }),
    ],
    ['documents.evidence.signed', when(data.signedAt)],
    ['documents.evidence.ip', str(data.ip) ?? '—'],
    ['documents.evidence.device', str(data.userAgent) ?? '—'],
  ];
  return (
    <div className="doc-evidence">
      <Eyebrow>{t('documents.evidence.title')}</Eyebrow>
      <dl className="doc-facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{t(k)}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="doc-hash">
        {t('documents.evidence.hash')} {sha256}
      </p>
    </div>
  );
}

const PRO_BLOCK: Record<string, MessageKey> = {
  not_required: 'documents.proSig.notRequired',
  already_signed: 'documents.proSig.alreadySigned',
  patient_signature_pending: 'documents.proSig.waitPatient',
  other_professional: 'documents.proSig.otherProfessional',
  archived: 'documents.proSig.archived',
};

function ProfessionalSignature({ doc }: { doc: DocumentDetail }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const fmt = useFmt();
  const caps = doc.capabilities;
  const [pscId, setPscId] = useState(caps.pscs[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  if (!doc.requiresProfessionalSignature) return null;
  const signed = doc.signatures.find((s) => s.kind === 'professional_icp');
  const block = caps.professionalBlock;

  const start = async () => {
    setBusy(true);
    try {
      const r = await call((api) =>
        api.POST('/documents/icp/sessions', { body: { pscId, documentId: doc.id } }),
      );
      // The professional authorizes at the PSC and comes back through the API callback.
      window.location.assign(r.authorizeUrl);
    } catch (e) {
      toast.error(reasonText(t, e));
      setBusy(false);
    }
  };

  return (
    <Card eyebrow={t('documents.proSig.title')}>
      <div className="doc-stack">
        {signed ? (
          <p className="doc-ok">
            {t('documents.proSig.signedBy', { name: signed.signerName, date: fmt.dateTime(signed.signedAt) })}
          </p>
        ) : block ? (
          <p className="muted small">
            {t(PRO_BLOCK[block] ?? 'documents.proSig.notRequired', { name: doc.professional?.name ?? '—' })}
          </p>
        ) : !caps.icpReady ? (
          <p className="doc-alert" role="alert">
            {t('documents.proSig.notConfigured')}
          </p>
        ) : can('documents.signature.professional') ? (
          <>
            <p className="muted small">{t('documents.proSig.hint')}</p>
            <Field label={t('documents.proSig.provider')}>
              <Select
                value={pscId}
                onValueChange={setPscId}
                options={caps.pscs.map((p) => ({ value: p.id, label: p.name }))}
              />
            </Field>
            <div className="doc-actions">
              <Button variant="nacre" size="sm" loading={busy} disabled={!pscId} onClick={() => void start()}>
                {t('documents.proSig.sign')}
              </Button>
            </div>
          </>
        ) : (
          <p className="muted small">{t('documents.proSig.noPermission')}</p>
        )}
      </div>
    </Card>
  );
}
