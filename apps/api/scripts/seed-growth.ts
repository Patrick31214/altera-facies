/**
 * Development data ONLY (called from seed.ts): growth — sales agents with a manager, leads in every
 * stage, confirmed waitlist entries with a referral, and published pre-launch content for Brazil.
 * Everything is created through the real actions.
 */
import type { MemoryMailer } from '@af/core';

type Run = <T>(id: string, input: unknown) => Promise<T>;

export async function seedGrowth(deps: {
  run: Run;
  accept: (link: string, displayName: string) => Promise<void>;
  enroll: (email: string) => Promise<string | null>;
  mailer: MemoryMailer;
}): Promise<void> {
  const { run, accept, enroll, mailer } = deps;
  const people: [string, string, string[]][] = [
    [
      'gerente@altera.local',
      'Gina Gerente',
      [
        'sales.lead.work',
        'platform.lead.read',
        'platform.lead.manage',
        'platform.agent.read',
        'platform.queue.read',
      ],
    ],
    ['vendas@altera.local', 'Lucas Ferreira', ['sales.lead.work']],
    ['mariana.couto@altera.local', 'Mariana Couto', ['sales.lead.work']],
  ];
  const ids = new Map<string, string>();
  for (const [email, name, keys] of people) {
    const inv = await run<{ link: string }>('team.invitation.create', {
      email,
      displayName: name,
      grants: keys.map((permissionKey) => ({ permissionKey, scopeType: 'platform' })),
    });
    await accept(inv.link, name);
    const id = await enroll(email);
    if (id) ids.set(email, id);
  }
  const manager = ids.get('gerente@altera.local')!;
  await run('sales.agent.upsert', {
    userId: manager,
    kind: 'employee',
    level: 'manager',
    countries: [],
    commissionBp: 0,
    commissionMonths: 0,
  });
  await run('sales.agent.upsert', {
    userId: ids.get('vendas@altera.local'),
    kind: 'autonomous',
    level: 'agent',
    managerUserId: manager,
    countries: ['BR'],
    region: 'São Paulo',
    commissionBp: 1500,
    commissionMonths: 12,
  });
  await run('sales.agent.upsert', {
    userId: ids.get('mariana.couto@altera.local'),
    kind: 'autonomous',
    level: 'agent',
    managerUserId: manager,
    countries: ['PT'],
    region: 'Lisboa',
    commissionBp: 1500,
    commissionMonths: 12,
  });

  const lucas = ids.get('vendas@altera.local')!;
  const leads: [string, string, string, string, string | null][] = [
    ['Dra. Helena Prado', 'helena@clinicasol.com.br', 'Clínica Sol', 'BR', null],
    ['Dr. Rafael Nunes', 'rafael@facebeauty.com.br', 'Face Beauty', 'BR', 'contacted'],
    ['Dra. Paula Reis', 'paula@reis.com.br', 'Reis Estética', 'BR', 'demo_scheduled'],
    ['Dra. Inês Costa', 'ines@clinicalisboa.pt', 'Clínica Lisboa', 'PT', null],
  ];
  for (const [name, email, clinicName, countryCode, stage] of leads) {
    const l = await run<{ id: string }>('sales.lead.create', {
      name,
      email,
      clinicName,
      countryCode,
      ownerUserId: countryCode === 'BR' ? lucas : ids.get('mariana.couto@altera.local'),
    });
    if (stage === 'contacted')
      await run('sales.lead.add_activity', {
        leadId: l.id,
        kind: 'call',
        body: 'Primeira conversa: interesse no Estúdio 3D.',
      });
    if (stage === 'demo_scheduled')
      await run('sales.lead.set_stage', {
        leadId: l.id,
        stage,
        demoAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      });
  }

  // Waitlist: confirmed entries (one referral) through the public endpoints.
  const consent = { privacy: true, marketing: true, version: '2026-11' };
  const token = (email: string) =>
    /confirmar\?token=([\w-]+)/.exec([...mailer.sent].reverse().find((m) => m.to === email)?.text ?? '')?.[1];
  let referral: string | undefined;
  for (const [email, name, profession] of [
    ['ana.lima@example.com', 'Ana Lima', 'Dentista'],
    ['bruno.alves@example.com', 'Bruno Alves', 'Médico'],
    ['carla.dias@example.com', 'Carla Dias', 'Biomédica'],
  ] as const) {
    await run('public.waitlist.join', {
      email,
      name,
      profession,
      countryCode: 'BR',
      locale: 'pt-BR',
      consent,
      ...(referral ? { referralCode: referral } : {}),
      utm: { source: 'instagram', campaign: 'pre-lancamento' },
    });
    const t = token(email);
    if (t) {
      const r = await run<{ referralCode: string }>('public.waitlist.confirm', { token: t });
      referral ??= r.referralCode;
    }
  }
  await run('public.waitlist.join', {
    email: 'diego.rocha@example.com',
    name: 'Diego Rocha',
    countryCode: 'PT',
    locale: 'pt-BR',
    consent,
  });

  // Published pre-launch content for Brazil (the built-in text, with a launch date).
  const current = await run<{ defaults: Record<string, unknown> }>('platform.site.content_get', {
    countryCode: 'BR',
    locale: 'pt-BR',
  });
  await run('platform.site.content_save', {
    countryCode: 'BR',
    locale: 'pt-BR',
    content: current.defaults,
    launchAt: new Date(Date.now() + 84 * 86_400_000).toISOString(),
    note: 'development seed',
  });
  await run('platform.site.content_publish', { countryCode: 'BR', locale: 'pt-BR' });
}
