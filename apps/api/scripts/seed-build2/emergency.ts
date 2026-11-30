import type { SeedContext } from './types';

/**
 * Emergency Assist development data: the default HOF pack installed and approved by the owner (the
 * medical lead in the seed) in both units, referral contacts and the responder rota.
 */
export async function seed(ctx: SeedContext): Promise<void> {
  const { run, orgId, clinics, actors } = ctx;
  for (const clinicId of [clinics.centro, clinics.jardins]) {
    const unit = { orgId, clinicId };
    const templates = await run<{ items: { key: string }[] }>('emergency.templates.list', {}, unit, actors.owner);
    const { installed } = await run<{ installed: { id: string }[] }>('emergency.templates.install', { templateKeys: templates.items.map((t) => t.key), locale: 'pt-BR' }, unit, actors.owner);
    for (const p of installed) {
      const detail = await run<{ versions: { id: string; status: string; contentHash: string }[] }>('emergency.protocols.get', { protocolId: p.id }, unit, actors.owner);
      const draft = detail.versions.find((v) => v.status === 'draft');
      if (draft) await run('emergency.protocols.versions.approve', { protocolId: p.id, versionId: draft.id, contentHash: draft.contentHash, note: 'Revisado pela responsável técnica (dados de desenvolvimento).' }, unit, actors.owner);
    }
    const contacts: { kind: string; name: string; role: string; phone: string; isPrimary?: boolean }[] = [
      { kind: 'specialist', name: 'Dr. Paulo Reis', role: 'cirurgião plástico', phone: '+5511991230001', isPrimary: true },
      { kind: 'hospital', name: 'Hospital Sírio-Libanês · PS', role: 'pronto-socorro', phone: '+551133940200' },
      { kind: 'specialist', name: 'Dra. Lúcia Matos', role: 'oftalmologista (retina)', phone: '+5511991230002' },
      { kind: 'emergency_service', name: 'SAMU', role: 'Serviço de Atendimento Móvel de Urgência', phone: '192' },
      { kind: 'emergency_service', name: 'Corpo de Bombeiros', role: 'Resgate', phone: '193' },
    ];
    for (const c of contacts) await run('emergency.contacts.create', c, unit, actors.owner);
    const settings = await run<{ candidates: { userId: string }[] }>('emergency.settings.get', {}, unit, actors.owner);
    const rota = [actors.professional.userId, actors.unitManager.userId, actors.owner.userId].filter((id) => settings.candidates.some((c) => c.userId === id));
    await run('emergency.settings.update', { responderUserIds: rota, escalationMinutes: 3 }, unit, actors.owner);
  }
}
