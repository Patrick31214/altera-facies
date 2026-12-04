import { describe, expect, it } from 'vitest';
import { looksLikeEmail, looksLikePhone, normalizeCodeInput, safeNext, secondsUntil, signInErrorMessage } from './auth-flow';
import { PATIENT_COOKIE, pickPatient, withParam } from './patient';

describe('sign-in helpers', () => {
  it('keeps only the digits of a typed or pasted code, at most six', () => {
    expect(normalizeCodeInput('042 917')).toBe('042917');
    expect(normalizeCodeInput('Seu código: 042-917.')).toBe('042917');
    expect(normalizeCodeInput('1234567890')).toBe('123456');
    expect(normalizeCodeInput('abc')).toBe('');
  });

  it('recognises e-mails and phone numbers', () => {
    expect(looksLikeEmail('helena@example.com')).toBe(true);
    expect(looksLikeEmail(' helena@example.com ')).toBe(true);
    expect(looksLikeEmail('helena@example')).toBe(false);
    expect(looksLikeEmail('helena example.com')).toBe(false);
    expect(looksLikePhone('(11) 98765-4321')).toBe(true);
    expect(looksLikePhone('+55 11 98765-4321')).toBe(true);
    expect(looksLikePhone('98765-4321')).toBe(false);
    expect(looksLikePhone('+55 11 98765-4321 0000 00')).toBe(false);
  });

  it('only returns to a path of the portal after signing in', () => {
    expect(safeNext('/consultas?x=1')).toBe('/consultas?x=1');
    expect(safeNext(null)).toBe('/');
    expect(safeNext(undefined)).toBe('/');
    expect(safeNext('')).toBe('/');
    expect(safeNext('https://evil.example')).toBe('/');
    expect(safeNext('//evil.example')).toBe('/');
    expect(safeNext('/\\evil.example')).toBe('/');
    expect(safeNext('/entrar')).toBe('/');
    expect(safeNext('/entrar?next=/x')).toBe('/');
    expect(safeNext('/entrar/x')).toBe('/');
    expect(safeNext('/convite/abc')).toBe('/');
  });

  it('counts whole seconds down to zero', () => {
    expect(secondsUntil(10_500, 10_000)).toBe(1);
    expect(secondsUntil(40_000, 10_000)).toBe(30);
    expect(secondsUntil(5_000, 10_000)).toBe(0);
  });

  it('maps every sign-in error to a message', () => {
    const time = (iso: string) => `T(${iso})`;
    expect(signInErrorMessage({ code: 'otp_invalid', details: { reason: 'wrong', attemptsLeft: 3 } }, time)).toEqual({ key: 'auth.wrongCode', params: { left: 3 } });
    expect(signInErrorMessage({ code: 'otp_invalid', details: { reason: 'wrong' } }, time)).toEqual({ key: 'auth.wrongCode', params: { left: 0 } });
    expect(signInErrorMessage({ code: 'otp_invalid', details: { reason: 'burned' } }, time)).toEqual({ key: 'auth.burnedCode' });
    expect(signInErrorMessage({ code: 'otp_invalid', details: { reason: 'expired' } }, time)).toEqual({ key: 'auth.expiredCode' });
    expect(signInErrorMessage({ code: 'otp_invalid' }, time)).toEqual({ key: 'auth.expiredCode' });
    expect(signInErrorMessage({ code: 'account_locked', details: { until: '2026-12-10T18:30:00Z' } }, time)).toEqual({ key: 'auth.locked', params: { time: 'T(2026-12-10T18:30:00Z)' } });
    expect(signInErrorMessage({ code: 'account_locked' }, time)).toEqual({ key: 'auth.locked', params: { time: '—' } });
    expect(signInErrorMessage({ code: 'rate_limited', details: { retryAfterSeconds: 25 } }, time)).toEqual({ key: 'errors.rateLimited', params: { seconds: 25 } });
    expect(signInErrorMessage({ code: 'rate_limited' }, time)).toEqual({ key: 'errors.rateLimited', params: { seconds: 60 } });
    expect(signInErrorMessage({ code: 'channel_not_connected' }, time).key).toBe('auth.whatsappUnavailable');
    expect(signInErrorMessage({ code: 'spend_paused' }, time).key).toBe('errors.spendPaused');
    expect(signInErrorMessage({ code: 'spend_limit_reached' }, time).key).toBe('errors.spendPaused');
    expect(signInErrorMessage({ code: 'invalid_credentials' }, time).key).toBe('auth.passkeyFailed');
    expect(signInErrorMessage({ code: 'invitation_invalid' }, time).key).toBe('invite.invalid');
    expect(signInErrorMessage({ code: 'link_expired' }, time).key).toBe('invite.expired');
    expect(signInErrorMessage({ code: 'link_revoked' }, time).key).toBe('invite.revoked');
    expect(signInErrorMessage({ code: 'validation_failed' }, time).key).toBe('errors.validation');
    expect(signInErrorMessage({ code: 'service_unavailable' }, time).key).toBe('errors.offline');
    expect(signInErrorMessage({ code: 'internal_error' }, time).key).toBe('errors.generic');
  });
});

describe('patient record and overlay URLs', () => {
  const clinics = [{ patientId: 'a' }, { patientId: 'b' }];
  it('keeps the saved clinic when it is still the account’s', () => {
    expect(PATIENT_COOKIE).toBe('af_portal_patient');
    expect(pickPatient(clinics, 'b')).toEqual({ patientId: 'b' });
    expect(pickPatient(clinics, 'gone')).toEqual({ patientId: 'a' });
    expect(pickPatient(clinics, null)).toEqual({ patientId: 'a' });
    expect(pickPatient([], 'a')).toBeNull();
  });

  it('sets and removes one query parameter, keeping the others', () => {
    expect(withParam('/fotos', '', 'foto', '1')).toBe('/fotos?foto=1');
    expect(withParam('/fotos', '?aba=2', 'foto', '1')).toBe('/fotos?aba=2&foto=1');
    expect(withParam('/fotos', '?aba=2&foto=1', 'foto', null)).toBe('/fotos?aba=2');
    expect(withParam('/fotos', '?foto=1', 'foto', null)).toBe('/fotos');
  });
});
