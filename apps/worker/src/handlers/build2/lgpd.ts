import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** LGPD: data export, correction and deletion requests, processing records: registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
