import { describe, expect, it } from 'vitest';
import {
  cameraGuidance,
  classifyCameraError,
  constraintLadder,
  detectPlatform,
  videoConstraints,
  type PlatformInfo,
} from './stream';

const err = (name: string, message = '') => Object.assign(new Error(message), { name });

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const IPHONE_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1';
const IPHONE_INSTAGRAM = `${IPHONE_SAFARI} Instagram 350.0.0`;
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const DESKTOP_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const platform = (
  userAgent: string,
  extra: Partial<{ standalone: boolean; maxTouchPoints: number }> = {},
): PlatformInfo =>
  detectPlatform({
    userAgent,
    maxTouchPoints: extra.maxTouchPoints ?? 0,
    standalone: extra.standalone ?? false,
    secureContext: true,
    hasMediaDevices: true,
  });

describe('constraints', () => {
  it('prefers 1280×720 for the AR mirror and the maximum for stills, always the front camera', () => {
    expect(videoConstraints('ar')).toMatchObject({
      facingMode: 'user',
      width: { ideal: 1280 },
      height: { ideal: 720 },
    });
    expect(videoConstraints('still')).toMatchObject({ facingMode: 'user', width: { ideal: 4096 } });
    expect(constraintLadder('ar')).toHaveLength(3);
    expect(constraintLadder('still').at(-1)).toEqual({});
  });
});

describe('classifyCameraError', () => {
  it('maps browser error names', () => {
    expect(classifyCameraError(err('NotAllowedError'))).toBe('denied');
    expect(classifyCameraError(err('PermissionDeniedError'))).toBe('denied');
    expect(classifyCameraError(err('NotAllowedError', 'Permission denied by permissions policy'))).toBe(
      'blocked_by_policy',
    );
    expect(classifyCameraError(err('NotFoundError'))).toBe('not_found');
    expect(classifyCameraError(err('OverconstrainedError'))).toBe('not_found');
    expect(classifyCameraError(err('NotReadableError'))).toBe('in_use');
    expect(classifyCameraError(err('TrackStartError'))).toBe('in_use');
    expect(classifyCameraError(err('AbortError'))).toBe('interrupted');
    expect(classifyCameraError(err('InsecureContextError'))).toBe('insecure');
    expect(classifyCameraError(err('UnsupportedError'))).toBe('unsupported');
    expect(classifyCameraError(new Error('x'))).toBe('unknown');
    expect(classifyCameraError('nope')).toBe('unknown');
  });
});

describe('platform detection', () => {
  it('recognises iOS Safari, iPadOS with a desktop UA, other iOS browsers and in-app browsers', () => {
    expect(platform(IPHONE_SAFARI)).toMatchObject({ isIOS: true, isIOSSafari: true, isInAppBrowser: false });
    expect(platform(IPAD_DESKTOP_UA, { maxTouchPoints: 5 })).toMatchObject({
      isIOS: true,
      isIOSSafari: true,
    });
    expect(platform(IPAD_DESKTOP_UA)).toMatchObject({ isIOS: false });
    expect(platform(IPHONE_CHROME)).toMatchObject({ isIOS: true, isIOSSafari: false });
    expect(platform(IPHONE_INSTAGRAM)).toMatchObject({
      isIOS: true,
      isIOSSafari: false,
      isInAppBrowser: true,
    });
    expect(platform(ANDROID_CHROME)).toMatchObject({ isAndroid: true, isIOS: false });
  });
});

describe('camera guidance', () => {
  it('iOS Safari: site settings steps plus the install hint', () => {
    const g = cameraGuidance('denied', platform(IPHONE_SAFARI));
    expect(g.title).toBe('camera.error.denied');
    expect(g.steps).toEqual(['camera.fix.iosSafari', 'camera.fix.iosInstall']);
    expect(g.retryable).toBe(true);
  });

  it('installed PWA on iOS: system settings, no install hint', () => {
    expect(cameraGuidance('denied', platform(IPHONE_SAFARI, { standalone: true })).steps).toEqual([
      'camera.fix.iosStandalone',
    ]);
  });

  it('the install hint never appears outside iOS Safari', () => {
    for (const ua of [IPHONE_CHROME, ANDROID_CHROME, DESKTOP_CHROME, IPHONE_INSTAGRAM]) {
      for (const kind of ['denied', 'not_found', 'in_use', 'unsupported', 'unknown'] as const) {
        expect(cameraGuidance(kind, platform(ua)).steps).not.toContain('camera.fix.iosInstall');
      }
    }
  });

  it('Android and desktop permission steps', () => {
    expect(cameraGuidance('denied', platform(ANDROID_CHROME)).steps).toEqual(['camera.fix.android']);
    expect(cameraGuidance('denied', platform(DESKTOP_CHROME)).steps).toEqual(['camera.fix.desktop']);
  });

  it('in-app browsers are told to open a real browser', () => {
    expect(cameraGuidance('unsupported', platform(IPHONE_INSTAGRAM)).steps).toEqual([
      'camera.fix.openInBrowser',
    ]);
    expect(cameraGuidance('unsupported', platform(DESKTOP_CHROME)).steps).toEqual([]);
  });

  it('policy and insecure contexts cannot be retried from the page', () => {
    expect(cameraGuidance('blocked_by_policy', platform(DESKTOP_CHROME)).retryable).toBe(false);
    expect(cameraGuidance('insecure', platform(DESKTOP_CHROME)).retryable).toBe(false);
    expect(cameraGuidance('in_use', platform(DESKTOP_CHROME)).steps).toEqual(['camera.fix.closeOtherApps']);
  });
});
