import { checkClinicStock } from '@af/core';
import type { SeedContext } from './types';

/**
 * Smart Stock & Purchase development data: two suppliers with the products they supply and their
 * last prices, the units' stock settings (the named person responsible for hyaluronidase), reorder
 * rules, a purchase order sent and partly received, a draft, a computed suggestion, and the stock
 * watch run once in both units (Jardins stocks a filler without hyaluronidase, so the safety alert
 * is open there).
 */
export async function seed(ctx: SeedContext): Promise<void> {
  const { run, orgId, clinics, actors, data, services } = ctx;
  const products = data.products as Record<'toxin' | 'filler' | 'biostimulator' | 'hyaluronidase', string>;
  const centro = { orgId, clinicId: clinics.centro };
  const jardins = { orgId, clinicId: clinics.jardins };
  // The units' local date (São Paulo): expiry and delivery dates are compared with it.
  const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(services.now().getTime() + n * 86_400_000));

  const medsul = await run<{ id: string }>(
    'purchasing.suppliers.create',
    {
      name: 'MedSul Distribuidora',
      legalName: 'MedSul Distribuidora de Produtos Médicos Ltda.',
      taxId: '11.222.333/0001-81',
      contactName: 'Renata Alves',
      email: 'pedidos@medsul.example',
      phone: '+5511940001000',
      whatsapp: true,
      leadTimeDays: 5,
      paymentTerms: '28 dias',
      minOrder: { amountCents: 100_000, currency: 'BRL' },
    },
    centro,
    actors.owner,
  );
  const estetica = await run<{ id: string }>(
    'purchasing.suppliers.create',
    {
      name: 'Estética Pro Atacado',
      contactName: 'Marcos Lima',
      email: 'comercial@esteticapro.example',
      phone: '+5521940002000',
      leadTimeDays: 9,
      paymentTerms: 'À vista',
    },
    centro,
    actors.owner,
  );
  for (const [supplierId, productId, cents, preferred, leadTimeDays] of [
    [medsul.id, products.toxin, 118_000, true, null],
    [medsul.id, products.hyaluronidase, 45_000, true, 3],
    [medsul.id, products.filler, 66_000, false, null],
    [estetica.id, products.filler, 64_000, true, null],
    [estetica.id, products.biostimulator, 175_000, true, 12],
  ] as const) {
    await run(
      'purchasing.suppliers.products.set',
      { supplierId, productId, lastPrice: { amountCents: cents, currency: 'BRL' }, preferred, leadTimeDays },
      centro,
      actors.owner,
    );
  }

  // The unit manager works in Centro only; the owner answers for Jardins.
  await run(
    'stock.settings.update',
    { hyaluronidaseGuardianId: actors.unitManager.userId, escalationMinutes: 30 },
    centro,
    actors.owner,
  );
  await run(
    'stock.settings.update',
    { hyaluronidaseGuardianId: actors.owner.userId, escalationMinutes: 30 },
    jardins,
    actors.owner,
  );
  await run(
    'stock.rules.set',
    {
      productId: products.toxin,
      minPackages: 2,
      reorderPointPackages: 3,
      targetPackages: 6,
      preferredSupplierId: medsul.id,
    },
    centro,
    actors.unitManager,
  );
  await run(
    'stock.rules.set',
    { productId: products.hyaluronidase, minPackages: 2, reorderPointPackages: 3 },
    centro,
    actors.unitManager,
  );

  // An order sent to MedSul, received in part (one lot of toxin), and a draft for Estética Pro.
  const sent = await run<{ id: string; lines: { id: string; productId: string }[] }>(
    'purchasing.orders.create',
    {
      supplierId: medsul.id,
      lines: [
        { productId: products.toxin, packages: 3 },
        { productId: products.hyaluronidase, packages: 2 },
      ],
      notes: 'Entregar na recepção da unidade Centro.',
    },
    centro,
    actors.unitManager,
  );
  await run('purchasing.orders.send', { orderId: sent.id }, centro, actors.unitManager);
  const toxinLine = sent.lines.find((l) => l.productId === products.toxin)!;
  await run(
    'purchasing.orders.receive',
    {
      orderId: sent.id,
      invoice: { number: '48213', date: day(0), total: { amountCents: 236_000, currency: 'BRL' } },
      lines: [{ lineId: toxinLine.id, code: 'C4410C', expiresOn: day(330), packages: 2 }],
    },
    centro,
    actors.unitManager,
  );
  await run(
    'purchasing.orders.create',
    { supplierId: estetica.id, lines: [{ productId: products.biostimulator, packages: 2 }] },
    centro,
    actors.unitManager,
  );

  // Jardins stocks a filler but no hyaluronidase: the safety alert opens there.
  await run(
    'stock.lots.receive',
    {
      productId: products.filler,
      code: 'JV-90112',
      expiresOn: day(390),
      packages: 3,
      supplierId: estetica.id,
      unitCost: { amountCents: 64_000, currency: 'BRL' },
    },
    jardins,
    actors.owner,
  );

  for (const unit of [centro, jardins]) await checkClinicStock(services, orgId, unit.clinicId);
  const suggestion = await run<{ id: string }>(
    'purchasing.suggestions.generate',
    {},
    centro,
    actors.unitManager,
  );
  Object.assign(data, {
    suppliers: { medsul: medsul.id, estetica: estetica.id },
    purchaseOrders: { sent: sent.id },
    suggestions: { centro: suggestion.id },
  });
}
