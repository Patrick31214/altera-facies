import type { SeedContext } from './types';

/** Care AI follow-up from day 0 to day 5: the suggested protocols and a follow-up started by a signed record. */
export async function seed(ctx: SeedContext): Promise<void> {
  const { run, orgId, clinics, actors } = ctx;
  const centro = { orgId, clinicId: clinics.centro };
  await run('care.protocols.install_defaults', {}, { orgId }, actors.owner);
  // Juliana's lip filler today: the professional records and signs it, which starts her follow-up.
  const sessions = ctx.data.sessions as Record<string, string>;
  const record = await run<{ id: string }>(
    'records.create',
    {
      sessionId: sessions['Juliana Prado'],
      transcript:
        'Preenchimento labial, 1 ml de ácido hialurônico, lote JV-88231. Sem intercorrências. Retorno em 15 dias.',
      applications: [
        {
          id: crypto.randomUUID(),
          productKind: 'filler',
          region: { id: 'lips', side: 'midline' },
          quantity: { value: 1, unit: 'ml' },
          lot: { code: 'JV-88231' },
        },
      ],
      intercurrences: [],
      returnInDays: 15,
      unparsedFragments: [],
      warnings: [],
    },
    centro,
    actors.professional,
  );
  await run('records.sign', { recordId: record.id }, centro, actors.professional);
  Object.assign(ctx.data, { care: { julianaRecord: record.id } });
}
