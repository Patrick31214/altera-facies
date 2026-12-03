import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** Beauty Plan sending, the patient view, acceptance, signature and payment: registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
