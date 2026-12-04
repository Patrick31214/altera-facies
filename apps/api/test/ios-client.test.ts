import { describe, expect, it } from 'vitest';
import { iosClientOf } from '../src/ios';

/** Build 5B · the X-Client header the iPhone/iPad app sends (`ios/<version> (<build>)`) routes to its profile. */
describe('iOS client header', () => {
  it('accepts the app exactly as it identifies itself', () => {
    expect(iosClientOf('ios/1.0.0 (1)')).toBe('ios');
    expect(iosClientOf('ios/12.3.1 (2026.12.4)')).toBe('ios');
    expect(iosClientOf('ios/1.0.0')).toBe('ios');
    expect(iosClientOf(['ios/2.0 (7)', 'web'])).toBe('ios');
    expect(iosClientOf(' ios/1.0.0 (1) ')).toBe('ios');
  });

  it('leaves every other client on the shared routes', () => {
    for (const v of [undefined, '', 'web', 'ios', 'ios/', 'ios/1.0.0 ()', 'ios/1.0.0 (1) extra', 'android/1.0.0 (1)', 'ios/1.0.0 (1);drop', `ios/${'1'.repeat(41)}`]) {
      expect(iosClientOf(v)).toBeNull();
    }
  });
});
