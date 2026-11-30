/**
 * Front camera access: resolution negotiation, error classification and platform-aware guidance (pt-BR texts come
 * from the `camera.*` catalog keys returned here).
 */

/** `ar`: live mirror at 1280 × 720 (fast detection and rendering). `still`: the camera's maximum for photos. */
export type CameraPurpose = 'ar' | 'still';

export function videoConstraints(purpose: CameraPurpose): MediaTrackConstraints {
  if (purpose === 'ar') {
    return {
      facingMode: 'user',
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 60 },
    };
  }
  // Very high ideals make every browser pick the camera's largest mode (orientation is applied by the browser).
  return { facingMode: 'user', width: { ideal: 4096 }, height: { ideal: 4096 }, frameRate: { ideal: 30 } };
}

/** Fallbacks when a camera rejects the preferred constraints. */
export function constraintLadder(purpose: CameraPurpose): MediaTrackConstraints[] {
  return [videoConstraints(purpose), { facingMode: 'user' }, {}];
}

export type CameraErrorKind =
  | 'denied'
  | 'blocked_by_policy'
  | 'not_found'
  | 'in_use'
  | 'insecure'
  | 'unsupported'
  | 'interrupted'
  | 'unknown';

/** Maps getUserMedia failures (DOMException names differ between browsers and versions) to one kind. */
export function classifyCameraError(error: unknown): CameraErrorKind {
  const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return message.includes('policy') ? 'blocked_by_policy' : 'denied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'not_found';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'in_use';
    case 'AbortError':
      return 'interrupted';
    case 'InsecureContextError':
      return 'insecure';
    case 'UnsupportedError':
      return 'unsupported';
    default:
      return 'unknown';
  }
}

export interface PlatformInfo {
  readonly isIOS: boolean;
  /** iOS Safari or an installed PWA on iOS (WebKit with full camera support). */
  readonly isIOSSafari: boolean;
  /** An in-app browser (Instagram, Facebook, WhatsApp…) that may not expose the camera. */
  readonly isInAppBrowser: boolean;
  readonly isAndroid: boolean;
  /** Running as an installed PWA. */
  readonly isStandalone: boolean;
  readonly isSecureContext: boolean;
  readonly hasMediaDevices: boolean;
}

export function detectPlatform(input: {
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
  secureContext: boolean;
  hasMediaDevices: boolean;
}): PlatformInfo {
  const ua = input.userAgent;
  // iPadOS reports a desktop Mac user agent; touch points give it away.
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && input.maxTouchPoints > 1);
  const isInAppBrowser = /FBAN|FBAV|Instagram|Line\/|WhatsApp|Twitter|LinkedInApp|TikTok|GSA\//.test(ua);
  const isIOSSafari = isIOS && !isInAppBrowser && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return {
    isIOS,
    isIOSSafari,
    isInAppBrowser,
    isAndroid: /Android/.test(ua),
    isStandalone: input.standalone,
    isSecureContext: input.secureContext,
    hasMediaDevices: input.hasMediaDevices,
  };
}

export function currentPlatform(): PlatformInfo {
  const nav = navigator as Navigator & { standalone?: boolean };
  return detectPlatform({
    userAgent: nav.userAgent,
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    standalone: nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true,
    secureContext: window.isSecureContext,
    hasMediaDevices: typeof nav.mediaDevices?.getUserMedia === 'function',
  });
}

export type CameraGuidanceKey =
  | 'camera.error.denied'
  | 'camera.error.blockedByPolicy'
  | 'camera.error.notFound'
  | 'camera.error.inUse'
  | 'camera.error.insecure'
  | 'camera.error.unsupported'
  | 'camera.error.interrupted'
  | 'camera.error.unknown'
  | 'camera.fix.iosSafari'
  | 'camera.fix.iosStandalone'
  | 'camera.fix.android'
  | 'camera.fix.desktop'
  | 'camera.fix.openInBrowser'
  | 'camera.fix.iosInstall'
  | 'camera.fix.closeOtherApps';

export interface CameraGuidance {
  /** What happened. */
  readonly title: CameraGuidanceKey;
  /** How to fix it on this device, in order. */
  readonly steps: readonly CameraGuidanceKey[];
  /** Whether "Tentar de novo" can help without leaving the page. */
  readonly retryable: boolean;
}

/** Platform-specific guidance; the iOS "install the PWA" hint appears only in iOS Safari, never elsewhere. */
export function cameraGuidance(kind: CameraErrorKind, platform: PlatformInfo): CameraGuidance {
  const iosInstallHint: CameraGuidanceKey[] =
    platform.isIOSSafari && !platform.isStandalone ? ['camera.fix.iosInstall'] : [];
  switch (kind) {
    case 'denied': {
      let fix: CameraGuidanceKey = 'camera.fix.desktop';
      if (platform.isIOS) fix = platform.isStandalone ? 'camera.fix.iosStandalone' : 'camera.fix.iosSafari';
      else if (platform.isAndroid) fix = 'camera.fix.android';
      return { title: 'camera.error.denied', steps: [fix, ...iosInstallHint], retryable: true };
    }
    case 'blocked_by_policy':
      return { title: 'camera.error.blockedByPolicy', steps: [], retryable: false };
    case 'not_found':
      return { title: 'camera.error.notFound', steps: [], retryable: true };
    case 'in_use':
      return { title: 'camera.error.inUse', steps: ['camera.fix.closeOtherApps'], retryable: true };
    case 'insecure':
      return { title: 'camera.error.insecure', steps: [], retryable: false };
    case 'unsupported':
      return {
        title: 'camera.error.unsupported',
        steps: platform.isInAppBrowser ? ['camera.fix.openInBrowser'] : [],
        retryable: false,
      };
    case 'interrupted':
      return { title: 'camera.error.interrupted', steps: [], retryable: true };
    case 'unknown':
      return { title: 'camera.error.unknown', steps: [], retryable: true };
  }
}

/** Opens the front camera, stepping down the constraint ladder only when the constraints themselves fail. */
/** Whether the page's Permissions-Policy allows the camera (null when the browser cannot tell). */
export function cameraAllowedByPolicy(): boolean | null {
  const doc = document as Document & {
    permissionsPolicy?: { allowsFeature(feature: string): boolean };
    featurePolicy?: { allowsFeature(feature: string): boolean };
  };
  const policy = doc.permissionsPolicy ?? doc.featurePolicy;
  return policy ? policy.allowsFeature('camera') : null;
}

export async function openFrontCamera(purpose: CameraPurpose, platform: PlatformInfo): Promise<MediaStream> {
  if (!platform.isSecureContext)
    throw Object.assign(new Error('insecure context'), { name: 'InsecureContextError' });
  if (!platform.hasMediaDevices)
    throw Object.assign(new Error('no mediaDevices'), { name: 'UnsupportedError' });
  if (cameraAllowedByPolicy() === false) {
    throw Object.assign(new Error('camera blocked by permissions policy'), { name: 'NotAllowedError' });
  }
  let lastError: unknown = null;
  for (const video of constraintLadder(purpose)) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (error) {
      lastError = error;
      // Only an unsatisfiable constraint (or no matching device) is worth retrying with looser ones.
      if (classifyCameraError(error) !== 'not_found') throw error;
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error('camera unavailable');
}

export function stopStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((t) => t.stop());
}
