'use client';

/**
 * Passkeys in the browser (WebAuthn). The library loads only when a passkey is used, so no
 * page pays for it in its first load.
 */
const webauthn = () => import('@simplewebauthn/browser');

export async function passkeysSupported(): Promise<boolean> {
  try {
    return (await webauthn()).browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

/** The person closed the system prompt (or it timed out): not an error to show. */
export function isPasskeyCancel(error: unknown): boolean {
  return error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'AbortError');
}

/** The browser's answer, in the JSON shape the API validates. */
export interface WebAuthnResponse {
  readonly [field: string]: unknown;
  readonly id: string;
  readonly rawId: string;
  readonly type: 'public-key';
  readonly response: Record<string, unknown>;
  readonly clientExtensionResults: Record<string, unknown>;
  readonly authenticatorAttachment?: string;
}

/** Signs in: the options come from the API (challenge, allowed credentials, RP id). */
export async function passkeyAssertion(options: Record<string, unknown>): Promise<WebAuthnResponse> {
  const { startAuthentication } = await webauthn();
  const r = await startAuthentication({ optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]['optionsJSON'] });
  return { ...r, response: { ...r.response }, clientExtensionResults: { ...r.clientExtensionResults } };
}

/** Creates a passkey on this device for the signed-in account. */
export async function passkeyAttestation(options: Record<string, unknown>): Promise<WebAuthnResponse> {
  const { startRegistration } = await webauthn();
  const r = await startRegistration({ optionsJSON: options as unknown as Parameters<typeof startRegistration>[0]['optionsJSON'] });
  return { ...r, response: { ...r.response }, clientExtensionResults: { ...r.clientExtensionResults } };
}
