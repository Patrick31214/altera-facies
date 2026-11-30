import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** Emergency Assist: protocols, referral contacts, incidents: registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
