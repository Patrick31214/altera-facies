'use client';

import { Button, Card, Pill, Skeleton } from '@af/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { deadlineTone, statusTone, type RequestPage } from './lib';
import './lgpd.css';

const SHOWN = 5;

/**
 * Privacy requests on the patient record (summary tab): the patient's data copies, corrections and
 * deletions, open ones first with their deadline; each opens over the record
 * (`/privacidade/pedidos/<id>`). Whoever may register one on the patient's behalf gets the button.
 */
export function PatientPrivacyCard({ patientId, archived }: { patientId: string; archived: boolean }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const pathname = usePathname();
  const [page, setPage] = useState<RequestPage | null>(null);
  const [failed, setFailed] = useState(false);
  // Reload whenever the record is back on screen (a request registered or decided over it).
  const own = pathname === `/pacientes/${patientId}`;

  useEffect(() => {
    if (!own) return;
    let live = true;
    call((api) => api.GET('/lgpd/requests', { params: { query: { patientId, status: 'all', assigned: 'anyone', limit: SHOWN } } })).then(
      (r) => {
        if (!live) return;
        setFailed(false);
        setPage(r);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [call, own, patientId]);

  const actions =
    can('lgpd.request.create') && !archived ? (
      <Button size="sm" variant="ghost" href={`/pacientes/${patientId}/privacidade/novo`}>
        {t('lgpd.card.new')}
      </Button>
    ) : undefined;

  return (
    <Card eyebrow={t('lgpd.card.title')} actions={actions}>
      {failed ? (
        <p className="af-error-text" role="alert">
          {t('lgpd.loadFailed')}
        </p>
      ) : !page ? (
        <Skeleton height={48} />
      ) : page.items.length === 0 ? (
        <p className="muted small">{t('lgpd.card.empty')}</p>
      ) : (
        <>
          <ul className="lgpd-card-list">
            {page.items.map((r) => (
              <li key={r.id}>
                <Link href={`/privacidade/pedidos/${r.id}`} scroll={false}>
                  <span>
                    <strong>{t(`lgpd.kind.${r.kind}`)}</strong>
                    {r.section ? <span className="muted small"> · {t(`lgpd.section.${r.section}`)}</span> : null}
                  </span>
                  <span className="lgpd-pills">
                    <Pill size="sm" tone={statusTone(r.status)}>
                      {t(`lgpd.status.${r.status}`)}
                    </Pill>
                    {r.deadline !== 'done' && (
                      <Pill size="sm" tone={deadlineTone(r.deadline)}>
                        {t(`lgpd.deadline.${r.deadline}`, { date: fmt.date(r.dueAt) })}
                      </Pill>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {page.nextCursor && (
            <Button size="sm" variant="quiet" href={`/privacidade?situacao=all&paciente=${patientId}`}>
              {t('lgpd.card.more')}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
