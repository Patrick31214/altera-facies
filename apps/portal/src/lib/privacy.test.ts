import { describe, expect, it } from 'vitest';
import { translator } from '@/i18n';
import { appliedFieldsText, canCancel, exportDownloadable, formatBytes, isOpen, kindFromParam, normalizeCode, openOfKind, statusTone, KIND_PARAM, type ExportInfo, type PrivacyRequest } from './privacy';

const t = translator('pt-BR');
const NOW = new Date('2026-12-03T12:00:00Z');

const exp = (over: Partial<ExportInfo> = {}): ExportInfo => ({ status: 'ready', readyAt: '2026-12-03T10:00:00.000Z', expiresAt: '2026-12-10T10:00:00.000Z', byteSize: 2048, fileCount: 3, contents: {}, downloads: 0, lastDownloadedAt: null, ...over });
const req = (kind: PrivacyRequest['kind'], status: PrivacyRequest['status']) => ({ kind, status }) as PrivacyRequest;

describe('privacy helpers (portal)', () => {
  it('maps request kinds to their URL values and back', () => {
    expect(KIND_PARAM.correction).toBe('correcao');
    expect(kindFromParam('copia')).toBe('export');
    expect(kindFromParam('exclusao')).toBe('deletion');
    expect(kindFromParam('x')).toBeNull();
    expect(kindFromParam(null)).toBeNull();
  });

  it('knows which requests are open and which the patient may cancel', () => {
    expect(isOpen({ status: 'open' })).toBe(true);
    expect(isOpen({ status: 'in_review' })).toBe(true);
    expect(isOpen({ status: 'completed' })).toBe(false);
    expect(canCancel({ kind: 'correction', status: 'open' })).toBe(true);
    expect(canCancel({ kind: 'deletion', status: 'in_review' })).toBe(true);
    expect(canCancel({ kind: 'export', status: 'open' })).toBe(false);
    expect(canCancel({ kind: 'correction', status: 'rejected' })).toBe(false);
    expect(openOfKind([req('export', 'open'), req('export', 'completed'), req('correction', 'open')], 'export')).toBe(1);
  });

  it('colours statuses', () => {
    expect(statusTone('completed')).toBe('ok');
    expect(statusTone('rejected')).toBe('err');
    expect(statusTone('cancelled')).toBe('line');
    expect(statusTone('in_review')).toBe('warn');
    expect(statusTone('open')).toBe('neutral');
  });

  it('allows the download only while the export is ready and not expired', () => {
    expect(exportDownloadable(exp(), NOW)).toBe(true);
    expect(exportDownloadable(exp({ expiresAt: '2026-12-03T11:59:59.000Z' }), NOW)).toBe(false);
    expect(exportDownloadable(exp({ status: 'building', expiresAt: null }), NOW)).toBe(false);
    expect(exportDownloadable(exp({ expiresAt: null }), NOW)).toBe(false);
    expect(exportDownloadable(null, NOW)).toBe(false);
  });

  it('formats sizes, corrected fields and typed codes', () => {
    expect(formatBytes(512, 'pt-BR')).toBe('512 B');
    expect(formatBytes(2048, 'pt-BR')).toBe('2 KB');
    expect(formatBytes(2.5 * 1024 * 1024, 'pt-BR')).toBe('2,5 MB');
    expect(formatBytes(3 * 1024 ** 4, 'en')).toBe('3,072 GB');
    expect(appliedFieldsText(t, ['fullName', 'address', 'contacts.add', 'unknown'])).toBe('nome, endereço, contato incluído');
    expect(appliedFieldsText(t, [])).toBe('');
    expect(normalizeCode(' 123-456 ')).toBe('123456');
  });
});
