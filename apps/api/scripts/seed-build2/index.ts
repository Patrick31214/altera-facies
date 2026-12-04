import { seed as clinical } from './clinical';
import { seed as agenda } from './agenda';
import { seed as anamnesis } from './anamnesis';
import { seed as documents } from './documents';
import { seed as beautyplan } from './beautyplan';
import { seed as purchasing } from './purchasing';
import { seed as finance } from './finance';
import { seed as marketing } from './marketing';
import { seed as messaging } from './messaging';
import { seed as care } from './care';
import { seed as portal } from './portal';
import { seed as passport } from './passport';
import { seed as voice } from './voice';
import { seed as emergency } from './emergency';
import { seed as lgpd } from './lgpd';
import type { SeedContext } from './types';

export { seedActor, type SeedContext } from './types';

/** Build 2 development data, module by module (the clinical core first). */
export async function seedBuild2(ctx: SeedContext): Promise<void> {
  for (const step of [clinical, agenda, anamnesis, documents, beautyplan, purchasing, finance, marketing, messaging, care, portal, passport, voice, emergency, lgpd]) await step(ctx);
}
