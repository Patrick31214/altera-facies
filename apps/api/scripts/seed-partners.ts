/**
 * Development data ONLY (called by seed.ts): the partner program of screen 16 — the default
 * commission rule (20% recurring for 12 months, 25% after 50 sales, 30% after 150), affiliates
 * and "Smart Purchase" partners, and one affiliate with a portal account (afiliada@altera.local).
 */
type Run = <T>(id: string, input: unknown) => Promise<T>;

export async function seedPartners(run: Run, helpers: { accept: (link: string, displayName: string) => Promise<void>; enroll: (email: string) => Promise<void> }): Promise<void> {
  await run('platform.commission.rule_create', {
    name: 'Afiliados · padrão',
    kind: 'percent',
    percentBp: 2000,
    duration: 'recurring',
    recurringMonths: 12,
    tiers: [
      { minSales: 50, percentBp: 2500 },
      { minSales: 150, percentBp: 3000 },
    ],
    appliesTo: 'any',
    isDefault: true,
    description: 'Pagamento todo dia 10 · Pix',
  });
  await run('platform.commission.program_update', { attributionModel: 'first_touch', attributionWindowDays: 90, holdDays: 30, minPayoutCents: { BRL: 5_000 }, defaultMinPayoutCents: 5_000 });
  const affiliates: [string, string, string, string][] = [
    ['Ana Lopes', 'ana.lopes@afiliados.local', 'curso de HOF', 'ANALOPES'],
    ['Rafa Martins', 'rafa@afiliados.local', 'criadora de conteúdo', 'RAFAMARTINS'],
    ['Dr. João Costa', 'joao.costa@afiliados.local', 'cirurgião-dentista', 'JOAOCOSTA'],
  ];
  for (const [displayName, email, origin, code] of affiliates) {
    await run('platform.partner.create', { kind: 'affiliate', displayName, email, origin, link: { code, landingPath: '/' }, invite: false });
  }
  await run('platform.partner.create', { kind: 'partner', displayName: 'Distribuidora Vértice', email: 'contato@vertice.local', origin: 'distribuidora', dealLabel: '8% por pedido', link: { code: 'VERTICE' }, invite: false });
  await run('platform.partner.create', { kind: 'partner', displayName: 'Academia HOF Sul', email: 'contato@hofsul.local', origin: 'academia', dealLabel: 'licenças Estudante', link: { code: 'HOFSUL' }, invite: false });
  // One affiliate with a portal account, for the partner-portal screens.
  const bia = await run<{ invitationLink: string }>('platform.partner.create', { kind: 'affiliate', displayName: 'Bia Santos', email: 'afiliada@altera.local', origin: 'biomédica', link: { code: 'BIASANTOS' }, invite: true });
  await helpers.accept(bia.invitationLink, 'Bia Santos');
  await helpers.enroll('afiliada@altera.local');
}
