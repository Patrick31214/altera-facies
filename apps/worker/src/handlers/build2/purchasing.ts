import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** Smart Stock & Purchase: suppliers, stock alerts, purchase orders, receiving: registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
