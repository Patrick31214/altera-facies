import type { SeedContext } from './types';

/**
 * Voice Clinic development data: none on purpose. A dictation exists only from real audio a person
 * recorded (transcribed by the speech service); seeding transcripts would be fake clinical content.
 * The stock lots and sessions it structures against come from the clinical seed.
 */
export async function seed(_ctx: SeedContext): Promise<void> {}
