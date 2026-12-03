import { randomBytes } from 'node:crypto';
import { BRAND_NAME } from '@af/config/brand';
import { AppError, executeAction, registry, type Locale } from '@af/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Build2RouteOptions } from './types';

/**
 * Agenda: the patient's one-time confirmation page (the link sent by "pedir confirmação" or a
 * reminder rule). A small server-rendered page in the patient's language, with two buttons; it
 * runs the public actions `agenda.confirmation_link.view` / `.respond`, so the rules, rate limits
 * and audit are the same as everywhere else. No script, strict CSP, no caching.
 */
type Status = 'open' | 'confirmed' | 'declined' | 'cancelled' | 'expired';
interface LinkView {
  clinicName: string;
  startsAt: string;
  timeZone: string;
  professionalName: string | null;
  procedureName: string | null;
  patientFirstName: string;
  locale: Locale;
  status: Status;
}

const T: Record<Locale, Record<string, string>> = {
  'pt-BR': {
    title: 'Confirmação de consulta',
    hello: 'Olá, {name}!',
    lead: 'Sua consulta na {clinic}:',
    with: 'com {pro}',
    confirm: 'Confirmar presença',
    decline: 'Não poderei ir',
    open: 'Por favor, confirme se poderá comparecer.',
    confirmed: 'Presença confirmada. Obrigado!',
    declined: 'Avisamos a clínica que você não poderá ir. A equipe vai entrar em contato para remarcar.',
    cancelled: 'Esta consulta foi cancelada. Em caso de dúvida, fale com a clínica.',
    expired: 'Este link não está mais ativo. Em caso de dúvida, fale com a clínica.',
    invalid: 'Link inválido ou expirado.',
    change: 'Mudou de ideia? Você pode alterar a resposta abaixo.',
    error: 'Não foi possível registrar agora. Tente novamente em instantes.',
  },
  en: {
    title: 'Appointment confirmation',
    hello: 'Hello, {name}!',
    lead: 'Your appointment at {clinic}:',
    with: 'with {pro}',
    confirm: 'Confirm attendance',
    decline: 'I cannot come',
    open: 'Please confirm whether you can come.',
    confirmed: 'Attendance confirmed. Thank you!',
    declined: 'We told the clinic you cannot come. The team will contact you to reschedule.',
    cancelled: 'This appointment was cancelled. If in doubt, contact the clinic.',
    expired: 'This link is no longer active. If in doubt, contact the clinic.',
    invalid: 'Invalid or expired link.',
    change: 'Changed your mind? You can change your answer below.',
    error: 'We could not record it now. Please try again shortly.',
  },
  es: {
    title: 'Confirmación de cita',
    hello: '¡Hola, {name}!',
    lead: 'Su cita en {clinic}:',
    with: 'con {pro}',
    confirm: 'Confirmar asistencia',
    decline: 'No podré ir',
    open: 'Por favor, confirme si podrá asistir.',
    confirmed: 'Asistencia confirmada. ¡Gracias!',
    declined: 'Avisamos a la clínica que no podrá ir. El equipo se pondrá en contacto para reprogramar.',
    cancelled: 'Esta cita fue cancelada. Si tiene dudas, comuníquese con la clínica.',
    expired: 'Este enlace ya no está activo. Si tiene dudas, comuníquese con la clínica.',
    invalid: 'Enlace inválido o vencido.',
    change: '¿Cambió de idea? Puede cambiar su respuesta abajo.',
    error: 'No fue posible registrarlo ahora. Intente de nuevo en instantes.',
  },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fill = (s: string, p: Record<string, string>) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in p ? esc(p[k]!) : m));

function page(locale: Locale, body: string, nonce: string): string {
  const t = T[locale];
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(t.title!)} · ${esc(BRAND_NAME)}</title>
<style nonce="${nonce}">
:root{color-scheme:light}body{margin:0;background:#F4F0EB;color:#16171C;font:16px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:440px;margin:0 auto;padding:32px 16px}
.card{background:#fff;border:1px solid #E7E0D8;border-radius:18px;padding:24px;box-shadow:0 1px 2px rgba(30,20,10,.06),0 18px 50px rgba(40,28,18,.14)}
h1{font:400 28px/1.2 Cardo,Georgia,serif;margin:0 0 8px}.muted{color:#77737E;font-size:14px}
.when{font-size:20px;font-weight:600;margin:12px 0 4px}.msg{margin:16px 0 0;padding:12px 14px;border-radius:12px;background:#F0EBE5}
.ok{background:#E2F3EE;color:#1F7A68}.warn{background:#FAF0DC;color:#8A5E14}
form{display:grid;gap:10px;margin-top:20px}button{min-height:48px;border-radius:12px;border:1px solid #16171C;font:600 16px Inter,system-ui,sans-serif;cursor:pointer}
.primary{background:#16171C;color:#fff}.ghost{background:#fff;color:#16171C;border-color:#E7E0D8}
footer{margin-top:24px;text-align:center;color:#A7A3AE;font-size:12px}
</style></head><body><main><div class="card">${body}</div><footer>${esc(BRAND_NAME)}</footer></main></body></html>`;
}

function render(view: LinkView, token: string, nonce: string, note?: string): string {
  const t = T[view.locale];
  const when = new Intl.DateTimeFormat(view.locale, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: view.timeZone }).format(new Date(view.startsAt));
  const detail = [view.procedureName, view.professionalName ? fill(t.with!, { pro: view.professionalName }) : null].filter(Boolean).map((s) => esc(s!)).join(' · ');
  const tone = view.status === 'confirmed' ? ' ok' : view.status === 'declined' || view.status === 'cancelled' ? ' warn' : '';
  const canAnswer = view.status === 'open' || view.status === 'confirmed' || view.status === 'declined';
  const buttons = canAnswer
    ? `<form method="post" action="/v1/agenda/confirmacao/${esc(token)}">
${view.status !== 'open' ? `<p class="muted">${esc(t.change!)}</p>` : ''}
${view.status !== 'confirmed' ? `<button class="primary" type="submit" name="response" value="confirmed">${esc(t.confirm!)}</button>` : ''}
${view.status !== 'declined' ? `<button class="ghost" type="submit" name="response" value="declined">${esc(t.decline!)}</button>` : ''}
</form>`
    : '';
  return page(
    view.locale,
    `<p class="muted">${esc(t.title!)}</p><h1>${fill(t.hello!, { name: view.patientFirstName })}</h1>
<p>${fill(t.lead!, { clinic: view.clinicName })}</p><p class="when">${esc(when)}</p>${detail ? `<p class="muted">${detail}</p>` : ''}
<p class="msg${tone}" role="status">${esc(note ?? t[view.status]!)}</p>${buttons}`,
    nonce,
  );
}

function send(reply: FastifyReply, status: number, html: string, nonce: string) {
  return reply
    .status(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('content-security-policy', `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`)
    .send(html);
}

function localeOf(req: FastifyRequest): Locale {
  return (req as FastifyRequest & { locale?: Locale }).locale ?? 'pt-BR';
}

export async function register(app: FastifyInstance, opts: Build2RouteOptions): Promise<void> {
  const { services } = opts;
  const run = (id: string, input: unknown, req: FastifyRequest) =>
    executeAction(registry.get(id)!, input, {
      services,
      actor: null,
      tenant: { orgId: null, clinicId: null },
      request: { requestId: req.id, ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null, deviceUuid: null },
      locale: localeOf(req),
    });

  await app.register((scope, _o, done) => {
    // The page's form posts application/x-www-form-urlencoded (no script on the page).
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 }, (_req, body, next) => {
      next(null, Object.fromEntries(new URLSearchParams(String(body))));
    });
    const limits = { config: { rateLimit: { max: 20, timeWindow: 60_000 } } };

    scope.get('/v1/agenda/confirmacao/:token', limits, async (req, reply) => {
      const nonce = randomBytes(16).toString('base64');
      const { token } = req.params as { token: string };
      try {
        const view = (await run('agenda.confirmation_link.view', { token }, req)).output as LinkView;
        return send(reply, 200, render(view, token, nonce), nonce);
      } catch (error) {
        if (error instanceof AppError && (error.code === 'not_found' || error.code === 'validation_failed')) return send(reply, 404, page(localeOf(req), `<h1>${esc(T[localeOf(req)].invalid!)}</h1>`, nonce), nonce);
        throw error;
      }
    });

    scope.post('/v1/agenda/confirmacao/:token', limits, async (req, reply) => {
      const nonce = randomBytes(16).toString('base64');
      const { token } = req.params as { token: string };
      const response = (req.body as Record<string, string> | null)?.response;
      try {
        const view = (await run('agenda.confirmation_link.respond', { token, response }, req)).output as LinkView;
        return send(reply, 200, render(view, token, nonce), nonce);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        if (error.code === 'not_found') return send(reply, 404, page(localeOf(req), `<h1>${esc(T[localeOf(req)].invalid!)}</h1>`, nonce), nonce);
        // The appointment changed meanwhile (cancelled, started): show its current state.
        try {
          const view = (await run('agenda.confirmation_link.view', { token }, req)).output as LinkView;
          return send(reply, error.status, render(view, token, nonce, error.code === 'invalid_state' || error.code === 'link_expired' ? undefined : T[view.locale].error), nonce);
        } catch {
          return send(reply, 404, page(localeOf(req), `<h1>${esc(T[localeOf(req)].invalid!)}</h1>`, nonce), nonce);
        }
      }
    });
    done();
  });
}
