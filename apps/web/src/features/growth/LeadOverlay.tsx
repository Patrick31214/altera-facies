'use client';

import { Button, Card, Field, Pill, Select, TextInput, Textarea, useToast } from '@af/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt } from '../founder/shared';
import { CopyField } from '../founder/CopyField';
import { ReasonModal } from '../founder/ReasonModal';
import type { LeadDetail } from '../founder/types';
import { LOST_REASONS, STAGE_TONE } from './stages';
import './growth.css';

type Person = { userId: string; name: string };
const MOVABLE = ['new', 'contacted', 'demo_scheduled', 'demo_done', 'lost'] as const;
type Movable = (typeof MOVABLE)[number];
type LostReason = (typeof LOST_REASONS)[number];
const ACTIVITY_KINDS = ['call', 'whatsapp', 'email', 'meeting', 'note'] as const;

function useParent(): string {
  const search = useSearchParams();
  const qs = search.toString();
  return `/founder/agentes/leads${qs ? `?${qs}` : ''}`;
}

/** The local "YYYY-MM-DDTHH:mm" of an ISO instant (for datetime-local inputs). */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** One lead: stage, next action, activities, assignment, trial and history. */
export function LeadOverlay({
  mode,
  data,
  agents,
  plans,
}: {
  mode: 'intercepted' | 'page';
  data: LeadDetail;
  agents: readonly Person[];
  plans: readonly { id: string; name: string }[];
}) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const parent = useParent();
  const l = data.lead;
  const P = { kind: 'platform' } as const;
  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      size="lg"
      eyebrow={t('growth.leads.title')}
      title={l.clinicName ?? l.name}
      description={[
        l.clinicName ? l.name : null,
        l.profession,
        l.countryCode,
        t(`growth.leads.source.${l.source}` as MessageKey),
      ]
        .filter(Boolean)
        .join(' · ')}
      headerAside={<Pill tone={STAGE_TONE[l.stage]}>{t(`growth.leads.stage.${l.stage}`)}</Pill>}
    >
      <div className="stack stack--lg">
        <dl className="growth-facts">
          <div>
            <dt>{t('growth.leads.email')}</dt>
            <dd>{l.email ?? '—'}</dd>
          </div>
          <div>
            <dt>{t('growth.leads.phone')}</dt>
            <dd>{l.phone ?? '—'}</dd>
          </div>
          <div>
            <dt>{t('growth.leads.owner')}</dt>
            <dd>{l.ownerName ?? t('growth.leads.unassigned')}</dd>
          </div>
          {l.demoAt && (
            <div>
              <dt>{t('growth.leads.demoAt')}</dt>
              <dd>{fmt.dateTime(l.demoAt)}</dd>
            </div>
          )}
          {l.mrrCents !== null && l.currency && (
            <div>
              <dt>{t('growth.agents.mrr')}</dt>
              <dd>{fmt.money(l.mrrCents, l.currency)}</dd>
            </div>
          )}
        </dl>
        {l.stage !== 'won' && l.stage !== 'trial' && <StageCard data={data} />}
        <ActivityCard leadId={l.id} />
        <NextActionCard data={data} />
        {can('platform.lead.manage', P) && agents.length > 0 && <AssignCard data={data} agents={agents} />}
        {!l.organizationId &&
          l.stage !== 'lost' &&
          plans.length > 0 &&
          can('platform.subscription.manage', P) && <TrialCard data={data} plans={plans} />}
        {data.queue.some((q) => q.status === 'open') && (
          <Card eyebrow={t('growth.leads.openItems')} variant="flat" padding="none">
            <ul className="growth-history">
              {data.queue
                .filter((q) => q.status === 'open')
                .map((q) => (
                  <li key={q.id}>
                    <span>
                      {t(`growth.queues.queue.${q.queue}` as MessageKey)}{' '}
                      {q.breached && (
                        <Pill size="sm" tone="err">
                          {t('growth.queues.breached')}
                        </Pill>
                      )}
                    </span>
                    <span className="muted small">{fmt.dateTime(q.dueAt)}</span>
                  </li>
                ))}
            </ul>
          </Card>
        )}
        <Card
          eyebrow={t('growth.leads.history')}
          count={data.activities.length}
          variant="flat"
          padding="none"
        >
          {data.activities.length === 0 ? (
            <p className="muted small">{t('growth.leads.noHistory')}</p>
          ) : (
            <ul className="growth-history">
              {data.activities.map((a) => (
                <li key={a.id}>
                  <strong>{t(`growth.leads.kind.${a.kind}` as MessageKey)}</strong>
                  {a.body && <span>{a.body}</span>}
                  <span className="muted small">
                    {fmt.dateTime(a.occurredAt)}
                    {a.actorName ? ` · ${a.actorName}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {can('platform.lead.manage', P) && <DeleteLead leadId={l.id} />}
      </div>
    </RouteSheet>
  );
}

function StageCard({ data }: { data: LeadDetail }) {
  const { t } = useApp();
  const { call } = useApi();
  const l = data.lead;
  const [stage, setStage] = useState<Movable>(
    (MOVABLE as readonly string[]).includes(l.stage) ? (l.stage as Movable) : 'contacted',
  );
  const [demoAt, setDemoAt] = useState(toLocalInput(l.demoAt));
  const [reason, setReason] = useState<LostReason>('no_response');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <WithOverlay>
      {(overlay) => (
        <Card eyebrow={t('growth.leads.moveTo')} variant="flat" padding="none">
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await call((api) =>
                    api.POST('/founder/leads/{leadId}/stage', {
                      params: { path: { leadId: l.id } },
                      body: {
                        stage,
                        ...(stage === 'demo_scheduled' && demoAt
                          ? { demoAt: new Date(demoAt).toISOString() }
                          : {}),
                        ...(stage === 'lost'
                          ? { lostReason: reason, ...(note.trim() ? { lostNote: note.trim() } : {}) }
                          : {}),
                      },
                    }),
                  );
                  overlay.closeAfterSave();
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <div className="founder-fields">
              <Field label={t('growth.leads.moveTo')}>
                <Select
                  value={stage}
                  onValueChange={(v) => setStage(v)}
                  options={MOVABLE.map((s) => ({ value: s, label: t(`growth.leads.stage.${s}`) }))}
                />
              </Field>
              {stage === 'demo_scheduled' && (
                <Field label={t('growth.leads.demoAt')} required error={fieldError(t, error, 'demoAt')}>
                  <TextInput
                    type="datetime-local"
                    value={demoAt}
                    onChange={(e) => setDemoAt(e.target.value)}
                  />
                </Field>
              )}
              {stage === 'lost' && (
                <Field label={t('growth.leads.lostReason')} error={fieldError(t, error, 'lostReason')}>
                  <Select
                    value={reason}
                    onValueChange={(v) => setReason(v)}
                    options={LOST_REASONS.map((r) => ({ value: r, label: t(`growth.leads.lost.${r}`) }))}
                  />
                </Field>
              )}
            </div>
            {stage === 'lost' && (
              <Field label={t('growth.leads.lostNote')} optional>
                <TextInput value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
              </Field>
            )}
            <ActionError error={error} />
            <div className="growth-actions">
              <Button type="submit" loading={busy} disabled={stage === l.stage && stage !== 'demo_scheduled'}>
                {t('growth.leads.save')}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </WithOverlay>
  );
}

function ActivityCard({ leadId }: { leadId: string }) {
  const { t } = useApp();
  const toast = useToast();
  const router = useRouter();
  const { call } = useApi();
  const [kind, setKind] = useState<(typeof ACTIVITY_KINDS)[number]>('call');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card eyebrow={t('growth.leads.activity')} variant="flat" padding="none">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void (async () => {
            setBusy(true);
            setError(null);
            try {
              await call((api) =>
                api.POST('/founder/leads/{leadId}/activities', {
                  params: { path: { leadId } },
                  body: { kind, body: body.trim() },
                }),
              );
              setBody('');
              toast.success(t('common.saved'));
              router.refresh();
            } catch (err) {
              setError(err);
            } finally {
              setBusy(false);
            }
          })();
        }}
      >
        <div className="growth-pair">
          <Field label={t('growth.leads.activityKindLabel')}>
            <Select
              value={kind}
              onValueChange={(v) => setKind(v)}
              options={ACTIVITY_KINDS.map((k) => ({ value: k, label: t(`growth.leads.activityKind.${k}`) }))}
            />
          </Field>
          <Field label={t('growth.leads.activityBody')} error={fieldError(t, error, 'body')}>
            <Textarea value={body} rows={2} maxLength={4000} onChange={(e) => setBody(e.target.value)} />
          </Field>
        </div>
        <ActionError error={error} />
        <div className="growth-actions">
          <Button type="submit" variant="ghost" loading={busy} disabled={!body.trim()}>
            {t('growth.leads.addActivity')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function NextActionCard({ data }: { data: LeadDetail }) {
  const { t } = useApp();
  const { call } = useApi();
  const l = data.lead;
  const [action, setAction] = useState(l.nextAction ?? '');
  const [due, setDue] = useState(toLocalInput(l.nextActionDueAt));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <WithOverlay>
      {(overlay) => (
        <Card eyebrow={t('growth.leads.nextAction')} variant="flat" padding="none">
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await call((api) =>
                    api.PATCH('/founder/leads/{leadId}', {
                      params: { path: { leadId: l.id } },
                      body: {
                        nextAction: action.trim() || null,
                        nextActionDueAt: due ? new Date(due).toISOString() : null,
                      },
                    }),
                  );
                  overlay.closeAfterSave();
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <div className="growth-pair">
              <Field
                label={t('growth.leads.nextDue')}
                optional
                error={fieldError(t, error, 'nextActionDueAt')}
              >
                <TextInput type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
              </Field>
              <Field label={t('growth.leads.nextAction')} optional error={fieldError(t, error, 'nextAction')}>
                <TextInput value={action} maxLength={300} onChange={(e) => setAction(e.target.value)} />
              </Field>
            </div>
            <ActionError error={error} />
            <div className="growth-actions">
              <Button type="submit" variant="ghost" loading={busy}>
                {t('growth.leads.save')}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </WithOverlay>
  );
}

function AssignCard({ data, agents }: { data: LeadDetail; agents: readonly Person[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const [owner, setOwner] = useState(data.lead.ownerUserId ?? 'none');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <WithOverlay>
      {(overlay) => (
        <Card eyebrow={t('growth.leads.assign')} variant="flat" padding="none">
          <form
            className="growth-toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await call((api) =>
                    api.POST('/founder/leads/{leadId}/assign', {
                      params: { path: { leadId: data.lead.id } },
                      body: { ownerUserId: owner === 'none' ? null : owner },
                    }),
                  );
                  overlay.closeAfterSave();
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <Select
              aria-label={t('growth.leads.owner')}
              value={owner}
              onValueChange={setOwner}
              options={[
                { value: 'none', label: t('growth.leads.unassigned') },
                ...agents.map((a) => ({ value: a.userId, label: a.name })),
              ]}
            />
            <Button
              type="submit"
              size="sm"
              variant="ghost"
              loading={busy}
              disabled={owner === (data.lead.ownerUserId ?? 'none')}
            >
              {t('growth.leads.assign')}
            </Button>
            <ActionError error={error} />
          </form>
        </Card>
      )}
    </WithOverlay>
  );
}

function TrialCard({ data, plans }: { data: LeadDetail; plans: readonly { id: string; name: string }[] }) {
  const { t } = useApp();
  const router = useRouter();
  const { call } = useApi();
  const l = data.lead;
  const [org, setOrg] = useState(l.clinicName ?? l.name);
  const [plan, setPlan] = useState(plans[0]?.id ?? '');
  const [email, setEmail] = useState(l.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [link, setLink] = useState<string | null>(null);
  if (link) {
    return (
      <Card eyebrow={t('growth.leads.trial')} variant="flat" padding="none">
        <div className="stack">
          <p>{t('growth.leads.trialStarted')}</p>
          <CopyField label={t('growth.leads.trialLink')} value={link} />
        </div>
      </Card>
    );
  }
  return (
    <Card eyebrow={t('growth.leads.trial')} variant="flat" padding="none">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void (async () => {
            setBusy(true);
            setError(null);
            try {
              const out = await call((api) =>
                api.POST('/founder/leads/{leadId}/trial', {
                  params: { path: { leadId: l.id } },
                  body: {
                    organizationName: org.trim(),
                    planId: plan,
                    billingCycle: 'monthly',
                    ...(email.trim() && email.trim() !== l.email ? { ownerEmail: email.trim() } : {}),
                  },
                }),
              );
              setLink(out.ownerInvitationLink);
              router.refresh();
            } catch (err) {
              setError(err);
            } finally {
              setBusy(false);
            }
          })();
        }}
      >
        <div className="founder-fields">
          <Field label={t('growth.leads.trialOrg')} required error={fieldError(t, error, 'organizationName')}>
            <TextInput value={org} maxLength={200} onChange={(e) => setOrg(e.target.value)} />
          </Field>
          <Field label={t('growth.leads.trialPlan')} error={fieldError(t, error, 'planId')}>
            <Select
              value={plan}
              onValueChange={setPlan}
              options={plans.map((p) => ({ value: p.id, label: p.name }))}
            />
          </Field>
          <Field label={t('growth.leads.email')} required error={fieldError(t, error, 'ownerEmail')}>
            <TextInput
              type="email"
              value={email}
              maxLength={320}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
        </div>
        <ActionError error={error} />
        <div className="growth-actions">
          <Button
            type="submit"
            variant="nacre"
            loading={busy}
            disabled={org.trim().length < 2 || !plan || !email.trim()}
          >
            {t('growth.leads.trial')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function DeleteLead({ leadId }: { leadId: string }) {
  const { t } = useApp();
  const { call } = useApi();
  const [open, setOpen] = useState(false);
  return (
    <WithOverlay>
      {(overlay) => (
        <div className="growth-actions">
          <Button variant="quiet" onClick={() => setOpen(true)}>
            {t('common.delete')}
          </Button>
          <ReasonModal
            open={open}
            onOpenChange={setOpen}
            danger
            title={t('growth.leads.deleteTitle')}
            description={t('common.trashNote')}
            confirmLabel={t('common.delete')}
            onConfirm={async (reason) => {
              await call((api) =>
                api.POST('/founder/leads/{leadId}/delete', {
                  params: { path: { leadId } },
                  body: { reason },
                }),
              );
              overlay.closeAfterSave();
            }}
          />
        </div>
      )}
    </WithOverlay>
  );
}

/** /founder/agentes/leads/novo */
export function NewLeadOverlay({
  mode,
  agents,
}: {
  mode: 'intercepted' | 'page';
  agents: readonly Person[];
}) {
  const { t } = useApp();
  const parent = useParent();
  const { call } = useApi();
  const [f, setF] = useState({
    name: '',
    email: '',
    phone: '',
    clinicName: '',
    profession: '',
    countryCode: 'BR',
    owner: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((cur) => ({ ...cur, [k]: e.target.value }));
  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      eyebrow={t('growth.leads.title')}
      title={t('growth.leads.new')}
    >
      <WithOverlay>
        {(overlay) => (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await call((api) =>
                    api.POST('/founder/leads', {
                      body: {
                        name: f.name.trim(),
                        email: f.email.trim() || null,
                        phone: f.phone.trim() || null,
                        clinicName: f.clinicName.trim() || null,
                        profession: f.profession.trim() || null,
                        countryCode: f.countryCode.trim().toUpperCase(),
                        ...(f.owner ? { ownerUserId: f.owner === 'none' ? null : f.owner } : {}),
                      },
                    }),
                  );
                  overlay.closeAfterSave();
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <Field label={t('growth.leads.name')} required error={fieldError(t, error, 'name')}>
              <TextInput value={f.name} maxLength={120} onChange={set('name')} autoComplete="off" />
            </Field>
            <Field label={t('growth.leads.clinic')} optional error={fieldError(t, error, 'clinicName')}>
              <TextInput value={f.clinicName} maxLength={200} onChange={set('clinicName')} />
            </Field>
            <div className="founder-fields">
              <Field label={t('growth.leads.email')} optional error={fieldError(t, error, 'email')}>
                <TextInput
                  type="email"
                  value={f.email}
                  maxLength={254}
                  onChange={set('email')}
                  autoComplete="off"
                />
              </Field>
              <Field label={t('growth.leads.phone')} optional error={fieldError(t, error, 'phone')}>
                <TextInput type="tel" value={f.phone} maxLength={40} onChange={set('phone')} />
              </Field>
            </div>
            <div className="founder-fields">
              <Field label={t('growth.leads.profession')} optional>
                <TextInput value={f.profession} maxLength={80} onChange={set('profession')} />
              </Field>
              <Field label={t('growth.leads.country')} required error={fieldError(t, error, 'countryCode')}>
                <TextInput value={f.countryCode} maxLength={2} onChange={set('countryCode')} />
              </Field>
            </div>
            {agents.length > 0 && (
              <Field label={t('growth.leads.owner')} hint={t('growth.leads.ownerHint')}>
                <Select
                  value={f.owner || 'auto'}
                  onValueChange={(v) => setF((cur) => ({ ...cur, owner: v === 'auto' ? '' : v }))}
                  options={[
                    { value: 'auto', label: t('growth.leads.ownerAuto') },
                    { value: 'none', label: t('growth.leads.unassigned') },
                    ...agents.map((a) => ({ value: a.userId, label: a.name })),
                  ]}
                />
              </Field>
            )}
            <ActionError error={error} />
            <div className="growth-actions">
              <Button
                type="submit"
                loading={busy}
                disabled={f.name.trim().length < 2 || f.countryCode.trim().length !== 2}
              >
                {t('growth.leads.create')}
              </Button>
            </div>
          </form>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
