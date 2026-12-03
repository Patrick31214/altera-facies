import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineAction } from '../../actions/define';
import { assertPatientAccess, loadPatient, ownScope, wide } from '../clinical/shared';
import { S, zId } from '../shared';
import { ageing, CurrencyTotals } from './calc';
import { viewOf } from './context';
import { FINANCE_PERMISSIONS as PERM } from './permissions';

/**
 * The patient's finance (record tab "Financeiro"): charges, payments, refunds, settlements and the
 * balance still owed, per currency. Own grants cover the professional's own patients; a person
 * holding the key over one unit sees that unit's charges (and the organization's own).
 */

const zPatientCharge = z.object({
  id: zId(),
  description: z.string(),
  clinicId: zId().nullable(),
  status: z.string(),
  amountCents: z.number().int(),
  refundedCents: z.number().int(),
  currency: z.string(),
  method: z.string().nullable(),
  installments: z.number().int().nullable(),
  createdAt: z.string(),
  paidAt: z.string().nullable(),
  dueOn: z.string(),
  open: z.boolean(),
  daysOverdue: z.number().int(),
  resolution: z
    .object({ id: zId(), kind: z.enum(['paid_outside', 'uncollectible', 'not_owed']), settledOn: z.string() })
    .nullable(),
  href: z.string(),
});

const KEYS = ['charged', 'paid', 'refunded', 'paidOutside', 'writtenOff', 'open', 'overdue'] as const;

interface Row extends Record<string, unknown> {
  id: string;
  description: string;
  clinic_id: string | null;
  status: string;
  amount_cents: number;
  refunded_cents: number;
  currency: string;
  method: string | null;
  installments: number | null;
  created_at: Date;
  paid_at: Date | null;
  due_on: string;
  w_id: string | null;
  w_kind: 'paid_outside' | 'uncollectible' | 'not_owed' | null;
  w_settled_on: string | null;
}

const OPEN = new Set(['pending', 'processing', 'requires_action', 'failed', 'expired']);
const LIMIT = 200;

export const patientFinance = defineAction({
  id: 'finance.patient.summary',
  method: 'GET',
  path: '/finance/patients/{patientId}',
  summary: S(
    'Cobranças, pagamentos e saldo do paciente',
    'The patient’s charges, payments and balance',
    'Cobros, pagos y saldo del paciente',
  ),
  tags: ['finance', 'patients'],
  auth: 'session',
  tenant: 'organization',
  permission: PERM.PATIENT_READ,
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ patientId: zId() }),
  output: z.object({
    today: z.string(),
    totals: z.array(
      z.object({
        currency: z.string(),
        charged: z.number().int(),
        paid: z.number().int(),
        refunded: z.number().int(),
        paidOutside: z.number().int(),
        writtenOff: z.number().int(),
        open: z.number().int(),
        overdue: z.number().int(),
      }),
    ),
    charges: z.array(zPatientCharge),
    truncated: z.boolean(),
  }),
  handler: async (ctx, input) => {
    const patient = await loadPatient(ctx, input.patientId, { includeArchived: true });
    await assertPatientAccess(ctx, PERM.PATIENT_READ, patient);
    const view = await viewOf(ctx);
    // Organization-wide holders see every unit; otherwise the unit in the header (and charges of no unit).
    const unit =
      wide(ctx, PERM.PATIENT_READ, null) || !ctx.tenant.clinicId
        ? sql``
        : sql`and (c.clinic_id = ${ctx.tenant.clinicId}::uuid or c.clinic_id is null)`;
    const r = await ctx.tx.execute<Row>(sql`
      select c.id, c.description, c.clinic_id, c.status, c.amount_cents, c.refunded_cents, c.currency, c.method, c.installments, c.created_at, c.paid_at,
        (c.expires_at at time zone ${view.timeZone})::date::text as due_on,
        w.id as w_id, w.kind as w_kind, w.settled_on::text as w_settled_on
      from payment_charges c
      left join finance_receivable_resolutions w on w.charge_id = c.id and w.deleted_at is null
      where c.organization_id = ${view.orgId} and c.purpose = 'patient' and c.deleted_at is null
        and c.payer_party_type = 'patient' and c.payer_party_id = ${patient.id}::uuid ${unit}
      order by c.created_at desc, c.id desc`);
    const totals = new CurrencyTotals(KEYS);
    const charges = r.rows.map((c) => {
      const amount = Number(c.amount_cents);
      const isOpen = OPEN.has(c.status) && !c.w_id;
      const a = ageing(c.due_on, view.today);
      if (c.status !== 'canceled') totals.add(c.currency, 'charged', amount);
      if (c.paid_at) totals.add(c.currency, 'paid', amount);
      totals.add(c.currency, 'refunded', Number(c.refunded_cents));
      if (c.w_kind === 'paid_outside') totals.add(c.currency, 'paidOutside', amount);
      if (c.w_kind === 'uncollectible') totals.add(c.currency, 'writtenOff', amount);
      if (isOpen) {
        totals.add(c.currency, 'open', amount);
        if (a.daysOverdue > 0) totals.add(c.currency, 'overdue', amount);
      }
      return {
        id: c.id,
        description: c.description,
        clinicId: c.clinic_id,
        status: c.status,
        amountCents: amount,
        refundedCents: Number(c.refunded_cents),
        currency: c.currency,
        method: c.method,
        installments: c.installments,
        createdAt: new Date(c.created_at).toISOString(),
        paidAt: c.paid_at ? new Date(c.paid_at).toISOString() : null,
        dueOn: c.due_on,
        open: isOpen,
        daysOverdue: isOpen ? a.daysOverdue : 0,
        resolution: c.w_id ? { id: c.w_id, kind: c.w_kind!, settledOn: c.w_settled_on! } : null,
        href: `/financeiro/recebimentos/cobrancas/${c.id}`,
      };
    });
    return {
      today: view.today,
      totals: totals.rows(),
      charges: charges.slice(0, LIMIT),
      truncated: charges.length > LIMIT,
    };
  },
});

export const patientActions = [patientFinance];
