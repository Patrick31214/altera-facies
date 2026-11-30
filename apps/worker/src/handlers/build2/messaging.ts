import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** WhatsApp (Cloud API) and the Secretary AI inbox: registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
