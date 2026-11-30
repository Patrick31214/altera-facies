'use client';

import { Select } from '@af/ui';
import { useRouter } from 'next/navigation';
import { setTenantCookies } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';

/** Organization / unit switcher. The choice is a UI preference; the API validates it on every call. */
export function TenantSwitcher() {
  const { session, selection, t } = useApp();
  const router = useRouter();
  if (!session || session.memberships.length === 0) return null;
  const groups = session.memberships.map((m) => ({
    label: m.organizationName,
    options: [
      { value: `${m.organizationId}|`, label: m.clinics.length > 1 ? `${m.organizationName} · ${t('shell.switcher.allUnits')}` : m.organizationName },
      ...(m.clinics.length > 1 ? m.clinics.map((c) => ({ value: `${m.organizationId}|${c.id}`, label: `${m.organizationName} · ${c.name}` })) : []),
    ],
  }));
  const value = `${selection.orgId ?? ''}|${selection.clinicId ?? ''}`;
  const single = session.memberships.length === 1 && (session.memberships[0]?.clinics.length ?? 0) <= 1;
  if (single) return null;
  return (
    <Select
      aria-label={t('shell.switcher.label')}
      value={value}
      groups={groups}
      onValueChange={(v) => {
        const [orgId, clinicId] = v.split('|');
        setTenantCookies(orgId || null, clinicId || null);
        router.refresh();
      }}
      size="sm"
    />
  );
}
