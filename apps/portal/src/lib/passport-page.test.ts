import { describe, expect, it } from 'vitest';
import { translator } from '@/i18n';
import type { Passport } from './passport';
import { esc, publicPageCsp, publicPageHeaders, publicPageStatus, renderPublicPassport, type LinkPreview, type PublicPageState } from './passport-page';
import { isPublicPath } from './public-paths';

describe('public Passport path', () => {
  it('is reachable without a portal session; the signed-in pages are not', () => {
    expect(isPublicPath('/p/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd')).toBe(true);
    expect(isPublicPath('/passaporte')).toBe(false);
    expect(isPublicPath('/privacidade')).toBe(false);
  });
});

const t = translator('pt-BR');
const NOW = new Date('2026-12-03T12:00:00Z');

const preview = (over: Partial<LinkPreview> = {}): LinkPreview => ({
  status: 'active',
  organizationName: 'Aurora',
  clinicName: 'Clínica Aurora <Centro>',
  timeZone: 'America/Sao_Paulo',
  expiresAt: '2026-12-10T15:00:00.000Z',
  sections: ['procedures', 'products', 'alerts'],
  recipientLabel: 'Dra. "Ana"',
  requiresCode: false,
  codeLockedUntil: null,
  ...over,
});

const passport: Passport = {
  generatedAt: '2026-12-03T12:00:00.000Z',
  sections: ['procedures', 'products', 'alerts', 'photos'],
  patient: { displayName: 'Helena D.', passportCode: 'AF-0042-HD' },
  organization: { name: 'Aurora' },
  summary: { sessions: 2, lastSessionAt: '2026-11-10T13:00:00.000Z', nextReturnOn: '2027-03-10', lots: 2 },
  entries: [
    {
      id: 'e1',
      sessionNumber: 2,
      date: '2026-11-10T13:00:00.000Z',
      clinicName: 'Clínica Aurora',
      professionalName: 'Dra. Ana',
      procedure: null,
      signed: true,
      areas: [{ regionId: 'glabella', label: 'Glabela', side: 'midline' }],
      applications: [{ productKind: 'hyaluronidase', productName: 'Hyalozima', brand: 'Apsen', lotCode: 'HY-77', expiresOn: '2027-01-31', quantity: 1, unit: 'vial', regionId: 'glabella', regionLabel: 'Glabela', side: 'midline', depth: null, technique: null }],
    },
  ],
  products: [{ productKind: 'hyaluronidase', productName: 'Hyalozima', brand: 'Apsen', lotCode: 'HY-77', expiresOn: '2027-01-31', lastUsedAt: '2026-11-10T13:00:00.000Z', uses: 1, total: { value: 1, unit: 'vial' } }],
  alerts: [{ kind: 'allergy', severity: 'high', description: 'Lidocaína <script>' }],
  photos: [{ id: 'p1', takenAt: '2026-11-10T13:00:00.000Z', angle: 'front', url: '/v1/files/p1/content?v=large', thumbnailUrl: null, width: null, height: null }],
};

const render = (state: PublicPageState) => renderPublicPassport({ state, t, locale: 'pt-BR', nonce: 'abc123', action: '/p/tok', now: NOW });

describe('public Passport page (no JavaScript, strict headers)', () => {
  it('escapes everything it prints', () => {
    expect(esc('<a href="x">\'&')).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
    expect(esc(null)).toBe('');
  });

  it('sends a strict CSP with the nonce, no-store, noindex and no referrer', () => {
    const csp = publicPageCsp('n1');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("style-src 'nonce-n1'");
    expect(csp).not.toContain('script-src');
    const h = publicPageHeaders('n1');
    expect(h['cache-control']).toContain('no-store');
    expect(h['x-robots-tag']).toContain('noindex');
    expect(h['referrer-policy']).toBe('no-referrer');
    expect(h['content-security-policy']).toBe(csp);
  });

  it('maps states to HTTP statuses', () => {
    expect(publicPageStatus({ kind: 'preview', preview: preview() })).toBe(200);
    expect(publicPageStatus({ kind: 'gone', reason: 'not_found' })).toBe(404);
    expect(publicPageStatus({ kind: 'gone', reason: 'expired' })).toBe(410);
    expect(publicPageStatus({ kind: 'error', message: 'x' })).toBe(503);
  });

  it('shows the preview without health data, with the open form (and the code field when needed)', () => {
    const html = render({ kind: 'preview', preview: preview() });
    expect(html).toContain('<style nonce="abc123">');
    expect(html).not.toContain('<script');
    expect(html).toContain('Clínica Aurora &lt;Centro&gt;');
    expect(html).toContain('Para Dra. &quot;Ana&quot;');
    expect(html).toContain('method="post" action="/p/tok"');
    expect(html).toContain('Tratamentos, Produtos e lotes, Alertas');
    expect(html).toContain('10 dez, 12:00');
    expect(html).not.toContain('name="code"');
    expect(html).toContain('noindex');
    const coded = render({ kind: 'preview', preview: preview({ requiresCode: true, recipientLabel: null }), error: 'Código incorreto. Tentativas restantes: 2.' });
    expect(coded).toContain('name="code"');
    expect(coded).toContain('role="alert"');
    expect(coded).not.toContain('Para ');
  });

  it('renders the opened Passport with lots, hyaluronidase, alerts and photos, escaped', () => {
    const html = render({ kind: 'passport', preview: preview(), passport });
    expect(html).toContain('Helena D.');
    expect(html).toContain('ID AF-0042-HD');
    expect(html).toContain('Hyalozima');
    expect(html).toContain('HY-77');
    expect(html).toContain('validade 31/01/2027');
    expect(html).toContain('Lidocaína &lt;script&gt;');
    expect(html).not.toContain('<script');
    expect(html).toContain('src="/v1/files/p1/content?v=large"');
    expect(html).toContain('Gerado em');
    expect(html).toContain('Retorno previsto 10/03/2027');
    expect(html).not.toContain('<form');
  });

  it('renders empty and unshared parts', () => {
    const empty: Passport = { ...passport, entries: [], products: [], alerts: [], photos: [], summary: { sessions: 0, lastSessionAt: null, nextReturnOn: null, lots: 0 } };
    const html = render({ kind: 'passport', preview: preview(), passport: empty });
    expect(html).toContain(t('passport.noTreatments'));
    expect(html).toContain(t('passport.noProducts'));
    expect(html).toContain(t('passport.noAlerts'));
    expect(html).toContain(t('passport.noPhotos'));
    const unshared = render({ kind: 'passport', preview: preview(), passport: { ...passport, entries: null, products: null, alerts: null, photos: null } });
    expect(unshared).not.toContain(`<h2>${t('passport.products')}</h2>`);
    expect(unshared).not.toContain(`<h2>${t('passport.photos')}</h2>`);
    expect(unshared).not.toContain('Hyalozima');
  });

  it('explains expired, revoked, unknown links and failures', () => {
    expect(render({ kind: 'gone', reason: 'expired', preview: preview() })).toContain(t('passport.public.expired'));
    expect(render({ kind: 'gone', reason: 'expired', preview: preview() })).toContain('Registros de Clínica Aurora');
    expect(render({ kind: 'gone', reason: 'revoked' })).toContain(t('passport.public.revokedBody'));
    expect(render({ kind: 'gone', reason: 'not_found' })).toContain(t('passport.public.notFound'));
    expect(render({ kind: 'error', message: 'Falhou <x>' })).toContain('Falhou &lt;x&gt;');
  });
});
