import { describe, expect, it } from 'vitest';
import {
  documentStatus,
  downloadName,
  emptyBlock,
  moveBlock,
  requestTone,
  secondsUntil,
  signingError,
  signingStep,
  templateTexts,
  toApiBlocks,
  toEditable,
  unknownVariables,
} from './status';
import type { SigningDone, SigningReading, SigningView } from './types';

const base = {
  archived: false,
  status: 'issued' as const,
  requiresPatientSignature: true,
  requiresProfessionalSignature: false,
  patientSignedAt: null,
  pendingRequest: null,
  lastRequestStatus: null,
};

describe('documentStatus', () => {
  it('says what the document waits for', () => {
    expect(documentStatus({ ...base, archived: true, status: 'signed' }).label).toBe(
      'documents.status.archived',
    );
    expect(documentStatus({ ...base, status: 'signed' })).toEqual({
      label: 'documents.status.signed',
      tone: 'ok',
    });
    expect(documentStatus(base).label).toBe('documents.status.toSend');
    expect(
      documentStatus({
        ...base,
        pendingRequest: { id: 'r', channel: 'email', expiresAt: '', openedAt: null, codeSentAt: null },
      }).label,
    ).toBe('documents.status.awaitingPatient');
    expect(documentStatus({ ...base, lastRequestStatus: 'locked' }).tone).toBe('err');
    expect(documentStatus({ ...base, lastRequestStatus: 'expired' }).label).toBe(
      'documents.status.linkExpired',
    );
    expect(documentStatus({ ...base, lastRequestStatus: 'cancelled' }).label).toBe('documents.status.toSend');
    expect(
      documentStatus({
        ...base,
        patientSignedAt: '2026-01-01T00:00:00Z',
        requiresProfessionalSignature: true,
        status: 'partially_signed',
      }).label,
    ).toBe('documents.status.awaitingProfessional');
    expect(
      documentStatus({ ...base, requiresPatientSignature: false, requiresProfessionalSignature: true }).label,
    ).toBe('documents.status.awaitingProfessional');
    expect(documentStatus({ ...base, requiresPatientSignature: false }).label).toBe(
      'documents.status.issued',
    );
  });

  it('colours requests', () => {
    expect(requestTone('signed')).toBe('ok');
    expect(requestTone('pending')).toBe('warn');
    expect(requestTone('locked')).toBe('err');
    expect(requestTone('cancelled')).toBe('line');
    expect(requestTone('expired')).toBe('line');
  });
});

describe('signing page steps', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const later = '2026-12-03T12:05:00Z';
  const earlier = '2026-12-03T11:55:00Z';
  const view: SigningView = {
    status: 'pending',
    clinicName: 'Clínica',
    documentTitle: 'Termo',
    patientFirstName: 'Ana',
    locale: 'pt-BR',
    expiresAt: later,
    channels: [{ channel: 'email', hint: 'a•••@x.com' }],
    code: null,
    signedAt: null,
    sealAvailable: true,
  };
  const code = {
    sentAt: earlier,
    expiresAt: later,
    channel: 'email' as const,
    hint: 'a•••@x.com',
    resendAt: earlier,
    attemptsLeft: 5,
    codesLeft: 4,
  };
  const reading = { accessExpiresAt: later } as SigningReading;

  it('follows the server state', () => {
    expect(signingStep(view, null, null, now)).toBe('channel');
    expect(signingStep({ ...view, code }, null, null, now)).toBe('code');
    expect(signingStep({ ...view, code: { ...code, expiresAt: earlier } }, null, null, now)).toBe('channel');
    expect(signingStep({ ...view, code: { ...code, attemptsLeft: 0 } }, null, null, now)).toBe('channel');
    expect(signingStep({ ...view, code }, reading, null, now)).toBe('read');
    expect(signingStep({ ...view, code }, { ...reading, accessExpiresAt: earlier }, null, now)).toBe('code');
    expect(signingStep({ ...view, sealAvailable: false }, null, null, now)).toBe('unavailable');
    expect(signingStep({ ...view, status: 'expired' }, null, null, now)).toBe('closed');
    expect(signingStep(view, reading, { status: 'signed' } as SigningDone, now)).toBe('done');
    expect(secondsUntil(later, now)).toBe(300);
    expect(secondsUntil(earlier, now)).toBe(0);
  });

  it('explains failures', () => {
    expect(signingError('otp_invalid', { reason: 'wrong_code', attemptsLeft: 3 })).toEqual({
      key: 'signing.wrongCode',
      params: { n: 3 },
    });
    expect(signingError('otp_invalid', { reason: 'code_expired' }).key).toBe('signing.codeExpired');
    expect(signingError('otp_invalid', { reason: 'access_expired' }).key).toBe('signing.accessExpired');
    expect(signingError('otp_invalid', { reason: 'access_invalid' }).key).toBe('signing.accessExpired');
    expect(signingError('otp_invalid', { reason: 'no_code' }).key).toBe('signing.noCode');
    expect(signingError('rate_limited', { reason: 'too_many_codes' }).key).toBe('signing.tooManyCodes');
    expect(signingError('rate_limited', {}).key).toBe('signing.wait');
    expect(signingError('channel_not_connected', {}).key).toBe('signing.whatsappDown');
    expect(signingError('link_expired', {}).key).toBe('signing.closed.expired');
    expect(signingError('link_revoked', { reason: 'locked' }).key).toBe('signing.closed.locked');
    expect(signingError('link_revoked', { reason: 'cancelled' }).key).toBe('signing.closed.cancelled');
    expect(signingError('signature_not_configured', {}).key).toBe('signing.unavailable');
    expect(signingError('not_found', {}).key).toBe('signing.notFound');
    expect(signingError('internal_error', {}).key).toBe('signing.error');
  });
});

describe('template editor blocks', () => {
  it('round-trips blocks and drops empty rows', () => {
    const editable = toEditable([
      { kind: 'heading', text: 'Riscos' },
      { kind: 'bullets', items: ['Dor', 'Edema'] },
      { kind: 'paragraph', text: 'Texto' },
    ]);
    expect(editable.map((b) => b.text)).toEqual(['Riscos', 'Dor\nEdema', 'Texto']);
    expect(new Set(editable.map((b) => b.key)).size).toBe(3);
    const withEmpty = [
      ...editable,
      emptyBlock(),
      { ...emptyBlock('bullets'), text: '- Hematoma\n\n• Assimetria ' },
      { ...emptyBlock('bullets'), text: ' \n ' },
    ];
    expect(toApiBlocks(withEmpty)).toEqual([
      { kind: 'heading', text: 'Riscos' },
      { kind: 'bullets', items: ['Dor', 'Edema'] },
      { kind: 'paragraph', text: 'Texto' },
      { kind: 'bullets', items: ['Hematoma', 'Assimetria'] },
    ]);
    expect(toEditable([{ kind: 'paragraph' }, { kind: 'bullets' }]).map((b) => b.text)).toEqual(['', '']);
  });

  it('moves blocks within bounds', () => {
    expect(moveBlock(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveBlock(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveBlock(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveBlock(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });

  it('finds unknown variables', () => {
    const texts = templateTexts(
      'Termo — {{patient.name}}',
      toEditable([
        { kind: 'paragraph', text: 'Em {{ date }}, {{paciente.nome}} e {{clinic.name}}; {{paciente.nome}}' },
      ]),
    );
    expect(unknownVariables(texts, ['patient.name', 'date', 'clinic.name'])).toEqual(['paciente.nome']);
  });

  it('cleans download names', () => {
    expect(downloadName('termo/toxina:1.pdf')).toBe('termo-toxina-1.pdf');
    expect(downloadName('')).toBe('documento.pdf');
  });
});
