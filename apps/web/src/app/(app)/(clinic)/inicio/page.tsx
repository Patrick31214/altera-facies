import { Button, Card, ComingSoon, Emph, Pill, TopBar } from '@af/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { CopilotEntry } from '@/components/CopilotEntry';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { NamedIcon } from '@/components/shell/icons';
import { load, requireSession, serverApi, tenantSelection } from '@/lib/api/server';
import { getLocale, getT } from '@/lib/locale';
import { canHere } from '@/lib/permissions';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('home.title') };
}

function greetingKey(hour: number) {
  if (hour < 12) return 'shell.greeting.morning' as const;
  if (hour < 18) return 'shell.greeting.afternoon' as const;
  return 'shell.greeting.evening' as const;
}

/** Home · Daily Briefing (screen 1). Widgets of modules built later stay compact "Em breve". */
export default async function HomePage() {
  const [session, sel, t, locale] = await Promise.all([requireSession(), tenantSelection(), getT(), getLocale()]);
  const api = await serverApi();
  const tz = session.user.timeZone;
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(now));
  const date = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short', timeZone: tz }).format(now);
  const membership = session.memberships.find((m) => m.organizationId === sel.orgId);
  const clinicName = membership?.clinics.find((c) => c.id === sel.clinicId)?.name ?? membership?.organizationName ?? '';

  const [team, security, entitlements] = await Promise.all([
    sel.orgId && canHere(session, 'team.member.read', sel) ? load(api.GET('/team/members', { params: { query: { limit: 200 } } })) : null,
    load(api.GET('/account/sessions')),
    sel.orgId && canHere(session, 'billing.entitlement.read', sel) ? load(api.GET('/org/entitlements')) : null,
  ]);
  const modulesOn = entitlements ? Object.entries(entitlements.enabled).filter(([k, v]) => k.startsWith('module.') && v).length : 0;
  const firstName = session.user.displayName;

  return (
    <div className="page">
      <TopBar
        title={
          <>
            {t(greetingKey(hour))} <Emph>{firstName}</Emph>
          </>
        }
        subtitle={clinicName ? t('home.subtitle', { date, clinic: clinicName }) : date}
        actions={<ClinicTopActions />}
      >
        <CopilotEntry />
      </TopBar>

      <div className="page-grid page-grid--3">
        <Card eyebrow={t('home.card.agenda')} icon={<NamedIcon name="CalendarBlank" />}>
          <ComingSoon variant="inline" />
        </Card>
        <Card eyebrow={t('home.card.revenue')} icon={<NamedIcon name="ChartLineUp" />}>
          <ComingSoon variant="inline" />
        </Card>
        <Card eyebrow={t('home.card.care')} icon={<NamedIcon name="Heartbeat" />}>
          <ComingSoon variant="inline" />
        </Card>
        <Card eyebrow={t('home.card.alerts')} icon={<NamedIcon name="Question" />}>
          <ComingSoon variant="inline" />
        </Card>
        <Card eyebrow={t('home.card.plansStock')} icon={<NamedIcon name="Sparkle" />}>
          <ComingSoon variant="inline" />
        </Card>

        {team && (
          <Card
            eyebrow={t('home.card.team')}
            icon={<NamedIcon name="UsersThree" />}
            count={team.items.length}
            actions={
              <Button size="sm" variant="ghost" href="/equipe">
                {t('home.card.teamOpen')}
              </Button>
            }
          >
            <p className="muted small">{t('home.card.teamBody', { count: team.items.length })}</p>
          </Card>
        )}

        {security && (
          <Card
            eyebrow={t('home.card.security')}
            icon={<NamedIcon name="ShieldCheck" />}
            actions={
              <Button size="sm" variant="ghost" href="/conta">
                {t('home.card.securityOpen')}
              </Button>
            }
          >
            <div className="stack">
              <Pill tone="ok" dot>
                {t('home.card.securityMfa')}
              </Pill>
              <Link href="/conta/sessoes" className="small">
                {t('home.card.securitySessions', { count: security.sessions.length })}
              </Link>
            </div>
          </Card>
        )}

        {entitlements && (
          <Card eyebrow={t('home.card.plan')} icon={<NamedIcon name="Tag" />}>
            {entitlements.subscription ? (
              <div className="stack">
                <div className="row">
                  <strong>{entitlements.subscription.planName}</strong>
                  {entitlements.subscription.trialEndsAt && (
                    <Pill tone="warn" size="sm">
                      {t('home.card.trialUntil', {
                        date: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: tz }).format(new Date(entitlements.subscription.trialEndsAt)),
                      })}
                    </Pill>
                  )}
                </div>
                <p className="muted small">{t('home.card.planModules', { count: modulesOn })}</p>
              </div>
            ) : (
              <p className="muted small">{t('home.card.planNone')}</p>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
