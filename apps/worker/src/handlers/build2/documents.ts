import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** Consent templates, e-signature (patients: OTP; professionals: ICP-Brasil) and PDF/A documents: registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
