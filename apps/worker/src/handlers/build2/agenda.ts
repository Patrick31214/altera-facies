import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** Agenda (professionals, rooms, appointments, waitlist) and the Daily Briefing: registers this module's job handlers. */
export function register(_jobs: JobRuntime, _platform: PlatformAdapters): void {}
