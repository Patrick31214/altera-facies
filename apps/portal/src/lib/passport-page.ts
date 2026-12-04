import type { paths } from '@af/sdk';
import type { Locale, MessageKey, TFunction } from '@/i18n';
import { formatDate, formatDayTime, formatShortDay } from './format';
import { entryLine, entryLots, formatCalendarDate, formatQuantity, sectionsText, type Passport } from './passport';

/**
 * The public page of a shared Passport link (`/p/<token>` on the portal's origin): plain
 * server-rendered HTML with no JavaScript at all, one inline stylesheet allowed by a nonce, so it
 * opens instantly on any phone and nothing on it can run code. Pure (unit-tested): the route
 * handler fetches, this renders.
 */
export type LinkPreview = paths['/public/passport/{token}']['get']['responses']['200']['content']['application/json'];

export type PublicPageState =
  | { kind: 'preview'; preview: LinkPreview; error?: string }
  | { kind: 'passport'; preview: LinkPreview; passport: Passport }
  | { kind: 'gone'; reason: 'expired' | 'revoked' | 'not_found'; preview?: LinkPreview }
  | { kind: 'error'; message: string };

export interface RenderInput {
  readonly state: PublicPageState;
  readonly t: TFunction;
  readonly locale: Locale;
  readonly nonce: string;
  /** Where the form posts (the page's own path). */
  readonly action: string;
  readonly now: Date;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(value: string | number | null | undefined): string {
  return (value === null || value === undefined ? '' : String(value)).replace(/[&<>"']/g, (c) => ESC[c]!);
}

/** The Content-Security-Policy of the page: nothing but its own styles, images and form. */
export function publicPageCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Headers of every answer: never stored, never indexed, the token never leaves as a referrer. */
export function publicPageHeaders(nonce: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store, max-age=0',
    pragma: 'no-cache',
    'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet',
    'referrer-policy': 'no-referrer',
    'content-security-policy': publicPageCsp(nonce),
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
  };
}

/** The HTTP status that goes with each state (the page always renders). */
export function publicPageStatus(state: PublicPageState): number {
  if (state.kind === 'gone') return state.reason === 'not_found' ? 404 : 410;
  if (state.kind === 'error') return 503;
  return 200;
}

const STYLE = `
:root{color-scheme:light;--ink:#1f1b18;--muted:#6f6660;--line:#e6ded6;--bg:#f4f0eb;--card:#fff;--warn:#9a5b00;--err:#b0323c}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:720px;margin:0 auto;padding:20px 16px 40px;display:grid;gap:16px}
h1,h2,h3{margin:0;line-height:1.2}
h1{font:400 28px/1.15 Georgia,"Times New Roman",serif}
h2{font-size:17px}
p{margin:0}
.eyebrow{font-size:11px;font-weight:650;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.muted{color:var(--muted)}
.small{font-size:13px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;display:grid;gap:10px}
.notice{border-left:3px solid var(--warn);padding:8px 12px;background:#fff8ec;border-radius:8px;font-size:14px}
.error{color:var(--err);font-size:14px}
.id{font-family:ui-monospace,Menlo,monospace;font-size:13px;letter-spacing:.06em;color:var(--muted)}
ul,ol{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.entry{display:grid;grid-template-columns:auto 1fr auto;gap:12px;padding:10px 0;border-bottom:1px solid var(--line)}
.entry:last-child{border-bottom:0}
.date{padding:3px 8px;border-radius:999px;background:var(--bg);font-size:12px;font-weight:600;white-space:nowrap;height:max-content}
.lot{font-family:ui-monospace,Menlo,monospace;font-size:12px;color:var(--muted);white-space:nowrap;text-align:right}
.applied{font-size:13px;display:grid;gap:2px;margin-top:4px}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;border:1px solid var(--line);font-size:12px;margin-left:6px}
.pill.err{border-color:var(--err);color:var(--err)}
.photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px}
.photos img{width:100%;height:auto;aspect-ratio:3/4;object-fit:cover;border-radius:10px;background:var(--line)}
form{display:grid;gap:10px}
label{font-weight:600;font-size:14px}
input{font:inherit;padding:12px;border:1px solid var(--line);border-radius:10px;min-height:48px;width:100%;letter-spacing:.1em}
button{font:inherit;font-weight:600;min-height:48px;padding:12px 20px;border:0;border-radius:999px;background:var(--ink);color:#fff;cursor:pointer}
footer{display:grid;gap:4px;color:var(--muted);font-size:13px}
@media print{body{background:#fff}.card{border-color:#ccc;break-inside:avoid}form{display:none}}
`;

function shell(input: RenderInput, title: string, body: string): string {
  return `<!doctype html><html lang="${esc(input.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><meta name="format-detection" content="telephone=no"><title>${esc(title)}</title><style nonce="${esc(input.nonce)}">${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function header(input: RenderInput, preview: LinkPreview): string {
  const { t, locale } = input;
  return `<header class="card"><p class="eyebrow">${esc(t('passport.public.from', { clinic: preview.clinicName }))}</p><h1>${esc(t('passport.public.title'))}</h1>${
    preview.recipientLabel ? `<p>${esc(t('passport.public.for', { recipient: preview.recipientLabel }))}</p>` : ''
  }<p class="muted small">${esc(t('passport.public.validUntil', { date: formatDayTime(preview.expiresAt, locale, preview.timeZone) }))}</p><p class="muted small">${esc(t('passport.public.shows', { list: sectionsText(t, preview.sections) }))}</p></header>`;
}

function openForm(input: RenderInput, preview: LinkPreview, error?: string): string {
  const { t } = input;
  const code = preview.requiresCode
    ? `<label for="code">${esc(t('passport.public.code'))}</label><input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" required aria-describedby="code-hint"><p id="code-hint" class="muted small">${esc(t('passport.public.codeHint'))}</p>`
    : '';
  return `<form class="card" method="post" action="${esc(input.action)}"><input type="hidden" name="locale" value="${esc(input.locale)}">${code}${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}<button type="submit">${esc(t('passport.public.open'))}</button><p class="muted small">${esc(t('passport.public.openHint'))}</p></form>`;
}

function passportBody(input: RenderInput, preview: LinkPreview, p: Passport): string {
  const { t, locale } = input;
  const tz = preview.timeZone;
  const kind = (k: string) => t(`passport.kind.${k}` as MessageKey);
  const parts: string[] = [];
  parts.push(
    `<section class="card"><p class="eyebrow">${esc(p.organization.name)}</p><h2>${esc(p.patient.displayName)}</h2><p class="id">${esc(t('passport.id', { code: p.patient.passportCode }))}</p><p class="small muted">${esc(
      [t('passport.sessions', { n: p.summary.sessions }), p.summary.lastSessionAt ? t('passport.lastSession', { date: formatDate(p.summary.lastSessionAt, locale, tz) }) : null, p.summary.nextReturnOn ? t('passport.nextReturn', { date: formatCalendarDate(p.summary.nextReturnOn, locale) }) : null]
        .filter(Boolean)
        .join(' · '),
    )}</p></section>`,
  );
  if (p.alerts !== null) {
    const items = p.alerts.map((a) => `<li><strong>${esc(t(`passport.alert.${a.kind}`))}</strong><span class="pill${a.severity === 'high' || a.severity === 'critical' ? ' err' : ''}">${esc(t(`passport.severity.${a.severity}`))}</span><br><span class="small">${esc(a.description)}</span></li>`);
    parts.push(`<section class="card"><h2>${esc(t('passport.alerts'))}</h2>${items.length ? `<ul>${items.join('')}</ul>` : `<p class="muted small">${esc(t('passport.noAlerts'))}</p>`}</section>`);
  }
  if (p.entries !== null) {
    const items = p.entries.map((e) => {
      const applied = e.applications
        .map(
          (a) =>
            `<span>${esc(a.productName ?? kind(a.productKind))}${a.brand ? ` (${esc(a.brand)})` : ''} — ${esc(t('passport.applied', { quantity: formatQuantity(a.quantity, locale), unit: t(`passport.unit.${a.unit}`), region: `${a.regionLabel} (${t(`passport.side.${a.side}`)})` }))}${a.lotCode ? ` · ${esc(t('passport.lot', { code: a.lotCode }))}` : ''}${a.expiresOn ? ` · ${esc(t('passport.expiresOn', { date: formatCalendarDate(a.expiresOn, locale) }))}` : ''}</span>`,
        )
        .join('');
      const meta = [formatDate(e.date, locale, tz), e.clinicName, e.professionalName ? t('passport.with', { name: e.professionalName }) : null, e.signed ? t('passport.signed') : null].filter(Boolean).join(' · ');
      return `<li class="entry"><span class="date">${esc(formatShortDay(e.date, locale, tz))}</span><span><strong>${esc(entryLine(e, kind) || t('passport.session', { n: e.sessionNumber ?? '' }))}</strong><br><span class="small muted">${esc(meta)}</span>${applied ? `<span class="applied">${applied}</span>` : ''}</span><span class="lot">${entryLots(e).map(esc).join('<br>')}</span></li>`;
    });
    parts.push(`<section class="card"><h2>${esc(t('passport.section.procedures'))}</h2>${items.length ? `<ol>${items.join('')}</ol>` : `<p class="muted small">${esc(t('passport.noTreatments'))}</p>`}</section>`);
  }
  if (p.products !== null) {
    const items = p.products.map(
      (x) =>
        `<li><strong>${esc(x.productName ?? kind(x.productKind))}</strong><span class="pill">${esc(kind(x.productKind))}</span><br><span class="small">${esc(
          [x.brand, x.lotCode ? t('passport.lot', { code: x.lotCode }) : t('passport.noLot'), x.expiresOn ? t('passport.expiresOn', { date: formatCalendarDate(x.expiresOn, locale) }) : null].filter(Boolean).join(' · '),
        )}</span><br><span class="small muted">${esc(`${t('passport.uses', { n: x.uses })} · ${formatQuantity(x.total.value, locale)} ${t(`passport.unit.${x.total.unit}`)} · ${t('passport.lastUsed', { date: formatDate(x.lastUsedAt, locale, tz) })}`)}</span></li>`,
    );
    parts.push(`<section class="card"><h2>${esc(t('passport.products'))}</h2>${items.length ? `<ul>${items.join('')}</ul>` : `<p class="muted small">${esc(t('passport.noProducts'))}</p>`}</section>`);
  }
  if (p.photos !== null) {
    const items = p.photos.map((ph) => `<img src="${esc(ph.thumbnailUrl ?? ph.url)}" alt="${esc(formatDate(ph.takenAt, locale, tz))}" loading="lazy" decoding="async">`);
    parts.push(`<section class="card"><h2>${esc(t('passport.photos'))}</h2>${items.length ? `<div class="photos">${items.join('')}</div>` : `<p class="muted small">${esc(t('passport.noPhotos'))}</p>`}</section>`);
  }
  parts.push(`<p class="muted small">${esc(t('passport.notice'))}</p>`);
  return parts.join('');
}

function footer(input: RenderInput, preview: LinkPreview, generatedAt?: string): string {
  const { t, locale } = input;
  const generated = generatedAt ? `<p>${esc(t('passport.public.generated', { date: formatDayTime(generatedAt, locale, preview.timeZone), expires: formatDayTime(preview.expiresAt, locale, preview.timeZone) }))}</p>` : '';
  return `<footer>${generated}<p>${esc(t('passport.public.audit'))}</p></footer>`;
}

export function renderPublicPassport(input: RenderInput): string {
  const { state, t } = input;
  const title = t('passport.public.title');
  const confidential = `<p class="notice">${esc(t('passport.public.confidential'))}</p>`;
  switch (state.kind) {
    case 'preview':
      return shell(input, title, `${header(input, state.preview)}${confidential}${openForm(input, state.preview, state.error)}${footer(input, state.preview)}`);
    case 'passport':
      return shell(input, title, `${header(input, state.preview)}${confidential}${passportBody(input, state.preview, state.passport)}${footer(input, state.preview, state.passport.generatedAt)}`);
    case 'gone': {
      const head = state.reason === 'expired' ? 'passport.public.expired' : state.reason === 'revoked' ? 'passport.public.revoked' : 'passport.public.notFound';
      const body = state.reason === 'expired' ? 'passport.public.expiredBody' : state.reason === 'revoked' ? 'passport.public.revokedBody' : 'passport.public.notFoundBody';
      const brand = state.preview ? `<p class="eyebrow">${esc(t('passport.public.from', { clinic: state.preview.clinicName }))}</p>` : '';
      return shell(input, t(head), `<section class="card">${brand}<h1>${esc(t(head))}</h1><p>${esc(t(body))}</p></section>`);
    }
    case 'error':
      return shell(input, title, `<section class="card"><h1>${esc(title)}</h1><p class="error" role="alert">${esc(state.message)}</p></section>`);
  }
}
