import { Emph, TopBar } from '@af/ui';
import { Suspense } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { getT } from '@/lib/locale';
import { EmergencyManage } from '../EmergencyManage';
import { MANAGE_TABS, type ManageTab } from '../tabs';
import { type SearchParams, first, caps } from './shared';

export async function ManagePage({ searchParams }: { searchParams: SearchParams }) {
  const [t, c] = await Promise.all([getT(), caps()]);
  const tab = first(searchParams.tab);
  return (
    <div className="page">
      <TopBar
        title={
          <>
            {t('emergency.manage.titleLead')} <Emph>{t('emergency.manage.titleEmph')}</Emph>
          </>
        }
        subtitle={t('emergency.manage.subtitle')}
        actions={<ClinicTopActions />}
      />
      <Suspense>
        <EmergencyManage tab={(MANAGE_TABS as readonly string[]).includes(tab) ? (tab as ManageTab) : 'protocolos'} caps={c} />
      </Suspense>
    </div>
  );
}
