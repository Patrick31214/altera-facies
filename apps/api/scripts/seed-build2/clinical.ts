import type { SeedContext } from './types';

/** Development data for the clinical core: patients, procedures, products, lots, today's sessions, records, a plan. */
export async function seed(ctx: SeedContext): Promise<void> {
  const { run, orgId, clinics, actors } = ctx;
  const centro = { orgId, clinicId: clinics.centro };
  // Dates are the units' local dates (São Paulo, UTC−3, no daylight saving time), like the agenda seed:
  // a UTC date would put "today" on the agenda's tomorrow between 21:00 and midnight.
  const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + offset * 86_400_000));
  const at = (offsetDays: number, hour: number, minute = 0) => new Date(`${day(offsetDays)}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-03:00`).toISOString();
  const procedures: Record<string, string> = {};
  for (const [name, category, durationMinutes, price] of [
    ['Toxina botulínica · terço superior', 'toxin', 45, 150_000],
    ['Preenchimento labial', 'filler', 60, 220_000],
    ['Bioestimulador de colágeno', 'biostimulator', 60, 280_000],
    ['Consulta de avaliação', 'consultation', 30, 30_000],
    ['Retorno', 'follow_up', 20, 0],
  ] as const) {
    const p = await run<{ id: string }>('procedures.create', { name, category, durationMinutes, price: { amountCents: price, currency: 'BRL' } }, { orgId }, actors.owner);
    procedures[category] = p.id;
  }
  const products: Record<string, string> = {};
  for (const [kind, name, stockUnit, quantityPerPackage, substances, minStock] of [
    ['toxin', 'Botox 100U', 'U', 100, ['botulinum_toxin'], 2],
    ['filler', 'Ácido hialurônico Lábios 1 ml', 'ml', 1, ['hyaluronic_acid', 'lidocaine'], 3],
    ['biostimulator', 'Bioestimulador PLLA', 'vial', 1, ['poly_l_lactic_acid'], 1],
    ['hyaluronidase', 'Hialuronidase 2000 UTR', 'vial', 1, ['hyaluronidase'], 2],
  ] as const) {
    const p = await run<{ id: string }>('stock.products.create', { kind, name, stockUnit, quantityPerPackage, substances, minStockPackages: minStock, reorderPackages: minStock * 2 }, { orgId }, actors.owner);
    products[kind] = p.id;
  }
  const geladeira = await run<{ id: string }>('stock.locations.create', { name: 'Geladeira 1', refrigerated: true }, centro, actors.owner);
  const lots: Record<string, string> = {};
  for (const [kind, code, expiresIn, packages, cost] of [
    ['toxin', 'C3456A', 240, 4, 1_200], // unitCost = per stock unit (U): R$ 1.200,00 per 100 U vial
    ['toxin', 'C2210B', 25, 1, 1_180],
    ['filler', 'JV-88231', 420, 6, 65_000],
    ['biostimulator', 'SC-7781', 300, 2, 180_000],
    ['hyaluronidase', 'HY-2025-17', 160, 3, 45_000],
  ] as const) {
    const lot = await run<{ id: string }>('stock.lots.receive', { productId: products[kind], code, expiresOn: day(expiresIn), packages, locationId: geladeira.id, unitCost: { amountCents: cost, currency: 'BRL' } }, centro, actors.owner);
    lots[code] = lot.id;
  }
  const people: [string, string, string, string][] = [
    ['Helena Duarte', '1986-03-14', '+5511987650001', '390.533.447-05'],
    ['Juliana Prado', '1991-07-22', '+5511987650002', '529.982.247-25'],
    ['Camila Torres', '1979-11-02', '+5511987650003', '857.252.770-20'],
    ['Fernanda Lima', '1995-01-30', '+5511987650004', '346.168.620-44'],
    ['Rodrigo Alves', '1983-09-09', '+5511987650005', '153.509.460-56'],
    ['Patrícia Gomes', '1972-05-18', '+5511987650006', '453.178.287-91'],
  ];
  const patients: Record<string, string> = {};
  for (const [fullName, birthDate, phone, cpf] of people) {
    const p = await run<{ id: string }>(
      'patients.create',
      { fullName, birthDate, documents: [{ country: 'BR', type: 'br.cpf', value: cpf }], contacts: [{ kind: 'phone', value: phone, isPrimary: true, whatsapp: true }, { kind: 'email', value: `${fullName.split(' ')[0]!.toLowerCase()}@example.com` }], responsibleProfessionalId: actors.professional.userId },
      centro,
      actors.owner,
    );
    patients[fullName] = p.id;
    for (const purpose of ['treatment', 'data_processing', 'photo_capture', 'face_capture', 'messaging', 'care_followup']) {
      await run('consents.record', { patientId: p.id, purpose, textVersion: '2026-11' }, centro, actors.professional);
    }
  }
  await run('patients.alerts.create', { patientId: patients['Camila Torres'], kind: 'allergy', severity: 'high', description: 'Alergia a lidocaína', blocks: ['lidocaine'] }, centro, actors.professional);
  // Today's agenda at Aurora Centro and a past session with a signed record.
  const sessions: Record<string, string> = {};
  for (const [name, hour, kind] of [
    ['Helena Duarte', 9, 'toxin'],
    ['Juliana Prado', 10, 'filler'],
    ['Camila Torres', 14, 'consultation'],
    ['Fernanda Lima', 16, 'biostimulator'],
  ] as const) {
    const s = await run<{ id: string }>('sessions.create', { patientId: patients[name], procedureId: procedures[kind], startsAt: at(0, hour), professionalId: actors.professional.userId }, centro, actors.professional);
    sessions[name] = s.id;
  }
  const past = await run<{ id: string }>('sessions.create', { patientId: patients['Helena Duarte'], procedureId: procedures.toxin, startsAt: at(-120, 10), professionalId: actors.professional.userId }, centro, actors.professional);
  await run('sessions.status', { sessionId: past.id, status: 'in_progress' }, centro, actors.professional);
  const record = await run<{ id: string }>(
    'records.create',
    {
      sessionId: past.id,
      transcript: 'Toxina, 20 unidades na glabela e 12 nos pés de galinha, lote C3456A. Sem intercorrências. Retorno em 15 dias.',
      applications: [
        { id: crypto.randomUUID(), productKind: 'toxin', region: { id: 'glabella', side: 'midline' }, quantity: { value: 20, unit: 'U' }, lot: { code: 'C3456A' } },
        { id: crypto.randomUUID(), productKind: 'toxin', region: { id: 'crows_feet', side: 'bilateral' }, quantity: { value: 12, unit: 'U' }, lot: { code: 'C3456A' } },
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
  await run('sessions.status', { sessionId: past.id, status: 'completed' }, centro, actors.professional);
  const plan = await run<{ id: string }>(
    'beauty_plans.create',
    {
      patientId: patients['Juliana Prado'],
      title: 'Plano de harmonização · Juliana',
      intro: 'Um plano em três etapas para lábios definidos e um terço superior descansado.',
      goals: [{ title: 'Lábios com mais definição' }, { title: 'Suavizar linhas da testa' }],
      items: [
        { title: 'Preenchimento labial', procedureId: procedures.filler, productKind: 'filler', regionIds: ['lips'], quantity: 1, unit: 'ml', plannedFor: day(7), priceCents: 220_000 },
        { title: 'Toxina terço superior', procedureId: procedures.toxin, productKind: 'toxin', regionIds: ['forehead', 'glabella'], plannedFor: day(21), priceCents: 150_000 },
        { title: 'Retorno de avaliação', procedureId: procedures.follow_up, plannedFor: day(36), priceCents: 0 },
      ],
      discountCents: 20_000,
      validUntil: day(30),
    },
    centro,
    actors.professional,
  );
  Object.assign(ctx.data, { procedures, products, lots, patients, sessions, records: { helenaToxin: record.id }, plans: { juliana: plan.id }, locations: { geladeira: geladeira.id } });
}
