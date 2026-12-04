import { Readable } from 'node:stream';
import { executeAction, registry, resolveTenant, type Actor, type Locale } from '@af/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Build2RouteOptions } from './types';

/**
 * Finance: the CSV export as one streamed file. Each page runs the `finance.export.page` action
 * (permissions, audit and keyset paging live there), so a ledger of millions of lines leaves in
 * constant memory. The first page runs before anything is sent: a refusal is an ordinary JSON
 * error. A browser link cannot carry headers, so the organization and unit may also come in the
 * query (`org`, `clinic`); they are checked against the person's memberships like the headers.
 */

interface ExportPage {
  filename: string;
  header: string;
  lines: string[];
  nextCursor: string | null;
}

type Req = FastifyRequest & { actor?: Actor | null; locale?: Locale; deviceUuid?: string | null };

const PASS = ['kind', 'from', 'to', 'granularity', 'allUnits'] as const;
/** Safety bound: a single file never exceeds this many pages of 1000 lines. */
const MAX_PAGES = 5000;
const BOM = String.fromCharCode(0xfeff);

export async function register(app: FastifyInstance, opts: Build2RouteOptions): Promise<void> {
  const { services } = opts;
  const action = registry.get('finance.export.page');
  if (!action) return;

  await app.register((scope, _o, done) => {
    scope.get(
      '/v1/finance/export.csv',
      { config: { rateLimit: { max: 10, timeWindow: 60_000 } } },
      async (request, reply) => {
        const req = request as Req;
        const query = (req.query ?? {}) as Record<string, unknown>;
        const header = (name: string) => {
          const v = req.headers[name];
          return typeof v === 'string' ? v : null;
        };
        const q = (name: string) => (typeof query[name] === 'string' ? query[name] : null);
        const actor = req.actor ?? null;
        const tenant = await resolveTenant(services, actor, {
          orgId: header('x-org-id') ?? q('org'),
          clinicId: header('x-clinic-id') ?? q('clinic'),
        });
        const input: Record<string, unknown> = {};
        for (const k of PASS) if (q(k) !== null) input[k] = q(k);
        const page = (cursor: string | null) =>
          executeAction(
            action,
            { ...input, ...(cursor ? { cursor } : {}) },
            {
              services,
              actor,
              tenant,
              request: {
                requestId: req.id,
                ip: req.ip,
                userAgent: header('user-agent'),
                deviceUuid: req.deviceUuid ?? null,
              },
              locale: req.locale ?? 'pt-BR',
            },
          ).then((r) => r.output as ExportPage);

        const first = await page(null);
        async function* body() {
          // A byte-order mark so spreadsheets read the file as UTF-8.
          yield `${BOM}${first.header}`;
          for (const line of first.lines) yield line;
          let cursor = first.nextCursor;
          for (let n = 1; cursor && n < MAX_PAGES; n++) {
            const next = await page(cursor);
            if (next.lines.length) yield next.lines.join('');
            cursor = next.nextCursor;
          }
        }
        return reply
          .header('content-type', 'text/csv; charset=utf-8')
          .header('content-disposition', `attachment; filename="${first.filename.replace(/[^\w.-]/g, '_')}"`)
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .send(Readable.from(body()));
      },
    );
    done();
  });
}
