import type { FastifyInstance } from 'fastify';
import type { Build2RouteOptions } from './types';
import { register as agenda } from './agenda';
import { register as anamnesis } from './anamnesis';
import { register as documents } from './documents';
import { register as beautyplan } from './beautyplan';
import { register as purchasing } from './purchasing';
import { register as finance } from './finance';
import { register as marketing } from './marketing';
import { register as messaging } from './messaging';
import { register as care } from './care';
import { register as portal } from './portal';
import { register as passport } from './passport';
import { register as voice } from './voice';
import { register as emergency } from './emergency';
import { register as lgpd } from './lgpd';

/** Every Build 2 scope module registers its own non-action routes (one file each). */
export async function registerBuild2Routes(app: FastifyInstance, opts: Build2RouteOptions): Promise<void> {
  await agenda(app, opts);
  await anamnesis(app, opts);
  await documents(app, opts);
  await beautyplan(app, opts);
  await purchasing(app, opts);
  await finance(app, opts);
  await marketing(app, opts);
  await messaging(app, opts);
  await care(app, opts);
  await portal(app, opts);
  await passport(app, opts);
  await voice(app, opts);
  await emergency(app, opts);
  await lgpd(app, opts);
}
