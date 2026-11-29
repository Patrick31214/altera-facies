import { ComingSoon, TopBar } from '@af/ui';
import type { MessageKey } from '@/i18n';
import { getT } from '@/lib/locale';

/** A module whose engine is built in a later release (law 14: only where the engine is not built yet). */
export async function ComingSoonPage({ label, actions }: { label: MessageKey; actions?: React.ReactNode }) {
  const t = await getT();
  const name = t(label);
  return (
    <div className="page">
      <TopBar title={name} actions={actions} />
      <ComingSoon variant="card" description={t('common.comingSoonModule', { module: name })} />
    </div>
  );
}
