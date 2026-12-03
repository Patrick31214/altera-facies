import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** The patient portal: patient sign-in and self-service (LGPD): registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
