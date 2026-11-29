import { Button, Card, EmptyState, Pill, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import type { MessageKey } from '@/i18n';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { can } from '@/lib/permissions';
import type { PermissionItem } from '../types';
import '../founder.css';

const MODULES: Record<string, MessageKey> = {
  platform: 'founder.perms.module.platform',
  team: 'founder.perms.module.team',
  org: 'founder.perms.module.org',
  billing: 'founder.perms.module.billing',
  spend: 'founder.perms.module.spend',
  ai: 'founder.perms.module.ai',
  account: 'founder.perms.module.account',
};

const SCOPES: Record<string, MessageKey> = {
  platform: 'founder.perms.scope.platform',
  organization: 'founder.perms.scope.organization',
  clinic: 'founder.perms.scope.clinic',
  own: 'founder.perms.scope.own',
};

/** /founder/permissoes: every permission of the platform space, by module, and the platform role templates. */
export async function PermissionsScreen() {
  const t = await getT();
  const session = await requireSession();
  const api = await serverApi();
  const [catalog, roles] = await Promise.all([load(api.GET('/team/permissions')), load(api.GET('/team/roles'))]);
  if (!catalog) {
    return (
      <div className="page">
        <TopBar title={t('founder.perms.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  const groups = new Map<string, PermissionItem[]>();
  for (const p of catalog.items) groups.set(p.module, [...(groups.get(p.module) ?? []), p]);
  const order = Object.keys(MODULES);
  const modules = [...groups.keys()].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  const labelOf = new Map(catalog.items.map((p) => [p.key, p.label]));
  const manageRoles = can(session, 'team.role.manage', { kind: 'platform' });

  return (
    <div className="page">
      <TopBar title={t('founder.perms.title')} subtitle={t('founder.perms.subtitle', { count: catalog.items.length })} actions={<FounderTopActions />} />
      <div className="page-split founder-align-start">
        <div className="stack">
          {modules.map((m) => (
            <Card key={m} id={`modulo-${m}`} eyebrow={MODULES[m] ? t(MODULES[m]) : m} count={groups.get(m)?.length ?? 0}>
              <div className="founder-perm-group">
                {(groups.get(m) ?? []).map((p) => (
                  <div key={p.key} className="founder-perm" id={`perm-${p.key}`}>
                    <span className="founder-cell-stack">
                      <span>{p.label}</span>
                      <span className="founder-mono muted">{p.key}</span>
                    </span>
                    <span className="row">
                      {p.allowedScopes.map((s) => (
                        <Pill key={s} size="sm" tone="line">
                          {SCOPES[s] ? t(SCOPES[s]) : s}
                        </Pill>
                      ))}
                    </span>
                    <span className="founder-perm__flag">
                      {p.sensitive && (
                        <Pill size="sm" tone="warn">
                          {t('founder.perms.sensitive')}
                        </Pill>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          ))}
        </div>
        <aside className="stack" aria-label={t('founder.perms.roles')}>
          <Card
            eyebrow={t('founder.perms.roles')}
            actions={
              <Button size="sm" variant="ghost" href="/founder/equipe">
                {t('founder.perms.openTeam')}
              </Button>
            }
          >
            <p className="muted small">{t('founder.perms.rolesBody')}</p>
          </Card>
          {(roles?.items ?? [])
            .filter((r) => !r.deleted)
            .map((r) => (
              <Card
                key={r.id}
                id={`funcao-${r.id}`}
                title={r.name}
                count={t('founder.perms.membersCount', { count: r.membersCount })}
                actions={
                  manageRoles ? (
                    <Button size="sm" variant="ghost" href={`/founder/equipe/funcoes/${r.id}`}>
                      {t('common.edit')}
                    </Button>
                  ) : undefined
                }
              >
                <div className="stack">
                  {r.description && <p className="muted small">{r.description}</p>}
                  <p className="small">{t('founder.perms.rolePermissions', { count: r.permissions.length })}</p>
                  <ul className="founder-role-perms">
                    {r.permissions.map((p) => (
                      <li key={`${p.permissionKey}:${p.scopeType}`}>
                        <a className="founder-link" href={`#perm-${p.permissionKey}`}>
                          {labelOf.get(p.permissionKey) ?? p.permissionKey}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              </Card>
            ))}
        </aside>
      </div>
    </div>
  );
}
