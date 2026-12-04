import type { ApiClient } from '@af/sdk';

/**
 * Consent before biometric processing (law 17, LGPD): photos of the face (`photo_capture`), the 3D face
 * (`face_capture`) and explanation videos with the patient's face (`explanation_video`). The patient agrees on
 * screen (the text shown is the version recorded); the professional's tap records it (`attested`).
 */
export type ConsentPurpose = 'photo_capture' | 'face_capture' | 'explanation_video';

/** Version of each consent text shown by the web app (bump it whenever the wording in the catalogs changes). */
export const CONSENT_TEXT_VERSION: Record<ConsentPurpose, string> = {
  photo_capture: 'web.photo_capture.2026-11',
  face_capture: 'web.face_capture.2026-11',
  explanation_video: 'web.explanation_video.2026-11',
};

export interface ConsentRow {
  readonly purpose: string;
  readonly grantedAt: string;
  readonly revokedAt: string | null;
}

/** Whether a consent for `purpose` is in force at `now` (granted, not revoked). */
export function hasValidConsent(rows: readonly ConsentRow[] | null | undefined, purpose: string, now: Date = new Date()): boolean {
  const t = now.getTime();
  return (rows ?? []).some(
    (c) => c.purpose === purpose && new Date(c.grantedAt).getTime() <= t && (c.revokedAt === null || new Date(c.revokedAt).getTime() > t),
  );
}

/** The purposes still missing among `wanted`. */
export function missingConsents(rows: readonly ConsentRow[] | null | undefined, wanted: readonly ConsentPurpose[], now: Date = new Date()): ConsentPurpose[] {
  return wanted.filter((p) => !hasValidConsent(rows, p, now));
}

type Call = <T>(fn: (api: ApiClient) => Promise<{ data?: T; error?: unknown; response: Response }>) => Promise<T>;

/**
 * Version of the text shown before Face AI / Photo AI analyse the face (`face3dPages.consent.faceAnalysis.*`):
 * recorded as a `face_capture` consent, the purpose the server requires for every face analysis.
 */
export const FACE_ANALYSIS_TEXT_VERSION = 'web.face_analysis.2026-12';

/** Records the patient's consent for each purpose (after they agreed on screen to the text of `textVersion`). */
export async function recordConsents(
  call: Call,
  patientId: string,
  purposes: readonly ConsentPurpose[],
  sessionId: string | null,
  textVersion: Partial<Record<ConsentPurpose, string>> = CONSENT_TEXT_VERSION,
): Promise<void> {
  for (const purpose of purposes) {
    await call((api) =>
      api.POST('/patients/{patientId}/consents', {
        params: { path: { patientId } },
        body: { purpose, textVersion: textVersion[purpose] ?? CONSENT_TEXT_VERSION[purpose], method: 'attested', ...(sessionId ? { sessionId } : {}) },
      }),
    );
  }
}
