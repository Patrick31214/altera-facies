import { EmptyState, TopBar } from '@af/ui';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { NamedIcon } from '@/components/shell/icons';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { AgendaBoard } from './AgendaBoard';
import { rangeOf } from './range';
import { parseAgendaParams } from './params';
import { agendaContext } from './server';
import { weekStart } from './time';

type SearchParams = Record<string, string | string[] | undefined>;

/** The agenda page (day, week, month), rendered under every agenda overlay. */
export async function AgendaPage({ searchParams = {} }: { searchParams?: SearchParams }) {
  const [gate, t] = await Promise.all([agendaContext(), getT()]);
  const header = (subtitle?: string) => <TopBar title={t('agenda.title')} subtitle={subtitle} actions={<ClinicTopActions />} />;
  if (gate.kind === 'no_clinic') {
    return (
      <div className="page">
        {header()}
        <EmptyState size="roomy" icon={<NamedIcon name="CalendarBlank" />} title={t('agenda.pickUnit')} description={t('agenda.pickUnitBody')} />
      </div>
    );
  }
  if (gate.kind === 'denied') {
    return (
      <div className="page">
        {header()}
        <EmptyState size="roomy" icon={<NamedIcon name="ShieldCheck" />} title={t('agenda.denied')} description={t('agenda.deniedBody')} />
      </div>
    );
  }
  const { scope, resources } = gate;
  const params = parseAgendaParams(searchParams, scope.timeZone);
  const range = rangeOf(params.view === 'mes' ? 'dia' : params.view, params.date, weekStart);
  const api = await serverApi();
  const first =
    params.view === 'mes'
      ? null
      : await load(api.GET('/agenda/clinics/{clinicId}/appointments', { params: { path: { clinicId: scope.clinicId }, query: { from: range.from, to: range.to, limit: 200, ...(params.professionalId ? { professionalId: params.professionalId } : {}) } } }));
  return (
    <div className="page">
      {header(scope.clinicName)}
      <AgendaBoard key={first ? first.items.map((i) => i.version).join(",") : "live"} scope={scope} resources={resources} params={params} initial={first && !first.nextCursor ? { from: range.from, to: range.to, items: first.items } : null} />
    </div>
  );
}
