import { Button, EmptyState, Icon, TopBar } from '@af/ui';
import { Buildings, LockSimple, MagnifyingGlass } from '@af/ui/icons';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import type { MessageKey } from '@/i18n';
import { getT } from '@/lib/locale';
import '../pages.css';
import { type Face3dStateKind, STATE_TEXT } from './shared';

/** A whole-page state (no unit selected, not allowed, not found), with the way back. */
export async function Face3dState({ title, kind, back }: { title: MessageKey; kind: Face3dStateKind; back?: { href: string; label: MessageKey } }) {
  const t = await getT();
  const icon = kind === 'no_clinic' ? Buildings : kind === 'not_found' ? MagnifyingGlass : LockSimple;
  return (
    <div className="page">
      <TopBar title={t(title)} actions={<ClinicTopActions />} />
      <EmptyState
        size="roomy"
        icon={<Icon icon={icon} />}
        title={t(STATE_TEXT[kind].title)}
        description={t(STATE_TEXT[kind].body)}
        action={
          back ? (
            <Button variant="ghost" href={back.href}>
              {t(back.label)}
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
