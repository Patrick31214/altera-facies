import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** Care AI follow-up from day 0 to day 5: registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
