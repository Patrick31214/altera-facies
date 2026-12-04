import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';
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

/** Every Build 2 scope module registers its own handlers (one file each). */
export function registerBuild2Modules(jobs: JobRuntime, platform: PlatformAdapters): void {
  agenda(jobs, platform);
  anamnesis(jobs, platform);
  documents(jobs, platform);
  beautyplan(jobs, platform);
  purchasing(jobs, platform);
  finance(jobs, platform);
  marketing(jobs, platform);
  messaging(jobs, platform);
  care(jobs, platform);
  portal(jobs, platform);
  passport(jobs, platform);
  voice(jobs, platform);
  emergency(jobs, platform);
  lgpd(jobs, platform);
}
