// Build 2 · Smart Stock & Purchase: suppliers, stock alerts, purchase orders, receiving: Drizzle tables (mirror of this module's migrations).
import { bigint, boolean, char, date, integer, jsonb, numeric, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';

/** Migration 0280. */
export const suppliers = pgTable('suppliers', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  name: text('name').notNull(),
  legalName: text('legal_name'),
  taxId: text('tax_id'),
  country: char('country', { length: 2 }).notNull().default('BR'),
  contactName: text('contact_name'),
  email: text('email'),
  phone: text('phone'),
  whatsapp: boolean('whatsapp').notNull().default(false),
  website: text('website'),
  leadTimeDays: integer('lead_time_days').notNull().default(7),
  paymentTerms: text('payment_terms'),
  minOrderCents: bigint('min_order_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }).notNull(),
  notes: text('notes'),
  active: boolean('active').notNull().default(true),
});

export const supplierProducts = pgTable('supplier_products', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  productId: uuid('product_id').notNull(),
  supplierSku: text('supplier_sku'),
  leadTimeDays: integer('lead_time_days'),
  lastPriceCents: bigint('last_price_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }),
  lastPricedAt: tstz('last_priced_at'),
  preferred: boolean('preferred').notNull().default(false),
});

/** Migration 0281. */
export type PurchaseOrderStatus = 'draft' | 'sent' | 'partially_received' | 'received' | 'closed' | 'cancelled';

export const purchaseOrderCounters = pgTable('purchase_order_counters', {
  organizationId: uuid('organization_id').primaryKey(),
  lastNumber: integer('last_number').notNull().default(0),
});

export const purchaseOrders = pgTable('purchase_orders', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  number: integer('number').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  status: text('status').$type<PurchaseOrderStatus>().notNull().default('draft'),
  currency: char('currency', { length: 3 }).notNull(),
  expectedOn: date('expected_on', { mode: 'string' }),
  source: text('source').$type<'manual' | 'suggestion'>().notNull().default('manual'),
  suggestionId: uuid('suggestion_id'),
  notes: text('notes'),
  sentAt: tstz('sent_at'),
  sentBy: uuid('sent_by'),
  receivedAt: tstz('received_at'),
  closedAt: tstz('closed_at'),
  closedBy: uuid('closed_by'),
  closeReason: text('close_reason'),
  cancelledAt: tstz('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
});

export const purchaseOrderLines = pgTable('purchase_order_lines', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  orderId: uuid('order_id').notNull(),
  productId: uuid('product_id').notNull(),
  position: integer('position').notNull(),
  packagesOrdered: integer('packages_ordered').notNull(),
  packagesReceived: integer('packages_received').notNull().default(0),
  unitPriceCents: bigint('unit_price_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }).notNull(),
  notes: text('notes'),
});

/** Append-only. */
export const purchaseReceipts = pgTable('purchase_receipts', {
  id: uuid('id').primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  orderId: uuid('order_id').notNull(),
  receivedAt: tstz('received_at').notNull(),
  receivedBy: uuid('received_by'),
  invoiceNumber: text('invoice_number'),
  invoiceDate: date('invoice_date', { mode: 'string' }),
  invoiceTotalCents: bigint('invoice_total_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }).notNull(),
  notes: text('notes'),
  createdAt: tstz('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

/** Append-only. */
export const purchaseReceiptLines = pgTable('purchase_receipt_lines', {
  id: uuid('id').primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  receiptId: uuid('receipt_id').notNull(),
  orderLineId: uuid('order_line_id').notNull(),
  productId: uuid('product_id').notNull(),
  lotId: uuid('lot_id').notNull(),
  packages: integer('packages').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  unitPriceCents: bigint('unit_price_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }).notNull(),
  createdAt: tstz('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

/** Migration 0282. */
export const stockReorderRules = pgTable('stock_reorder_rules', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  productId: uuid('product_id').notNull(),
  locationId: uuid('location_id'),
  minPackages: integer('min_packages').notNull().default(0),
  reorderPointPackages: integer('reorder_point_packages').notNull().default(0),
  targetPackages: integer('target_packages'),
  preferredSupplierId: uuid('preferred_supplier_id'),
});

export const stockSettings = pgTable('stock_settings', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  hyaluronidaseGuardianId: uuid('hyaluronidase_guardian_id'),
  escalationMinutes: integer('escalation_minutes').notNull().default(60),
  expiryAlertDays: integer('expiry_alert_days').array().notNull().default([90, 60, 30]),
  forecastWindowDays: integer('forecast_window_days').notNull().default(90),
  safetyDays: integer('safety_days').notNull().default(7),
  reviewDays: integer('review_days').notNull().default(30),
  defaultLeadTimeDays: integer('default_lead_time_days').notNull().default(7),
});

/** Migration 0283. */
export type StockAlertKind = 'expiring' | 'expired' | 'below_minimum' | 'hyaluronidase_low';
export type StockAlertStatus = 'open' | 'acknowledged' | 'resolved';
export type StockAlertResolution = 'stock_restored' | 'lot_depleted' | 'lot_removed' | 'no_fillers' | 'rule_removed' | 'superseded';

export const stockAlerts = pgTable('stock_alerts', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  kind: text('kind').$type<StockAlertKind>().notNull(),
  severity: text('severity').$type<'info' | 'attention' | 'urgent'>().notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  productId: uuid('product_id'),
  lotId: uuid('lot_id'),
  thresholdDays: integer('threshold_days'),
  status: text('status').$type<StockAlertStatus>().notNull().default('open'),
  openedAt: tstz('opened_at').notNull(),
  acknowledgedAt: tstz('acknowledged_at'),
  acknowledgedBy: uuid('acknowledged_by'),
  acknowledgeNote: text('acknowledge_note'),
  resolvedAt: tstz('resolved_at'),
  resolution: text('resolution').$type<StockAlertResolution>(),
  escalationLevel: integer('escalation_level').notNull().default(0),
  lastNotifiedAt: tstz('last_notified_at'),
  nextEscalationAt: tstz('next_escalation_at'),
  data: jsonb('data').$type<Record<string, string | number | boolean | null>>().notNull().default({}),
});

/** Migration 0284. */
export interface PurchaseSuggestionLine {
  productId: string;
  productName: string;
  productKind: string;
  stockUnit: string;
  supplierId: string | null;
  supplierName: string | null;
  packages: number;
  unitPriceCents: number | null;
  currency: string | null;
  reasons: string[];
  usableQuantity: number;
  usablePackages: number;
  incomingPackages: number;
  dailyUse: number;
  daysLeft: number | null;
  wasteQuantity: number;
  leadTimeDays: number;
  minPackages: number;
  reorderPointPackages: number;
  targetPackages: number;
  useFirstLot: { id: string; code: string; expiresOn: string } | null;
}

export interface PurchaseSuggestionAiProposal {
  productId: string;
  packages: number;
  reason: string;
}

export const purchaseSuggestions = pgTable('purchase_suggestions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  status: text('status').$type<'open' | 'ordered' | 'dismissed'>().notNull().default('open'),
  generatedAt: tstz('generated_at').notNull(),
  generatedBy: uuid('generated_by'),
  params: jsonb('params').$type<Record<string, string | number | boolean | null>>().notNull(),
  lines: jsonb('lines').$type<PurchaseSuggestionLine[]>().notNull(),
  totals: jsonb('totals').$type<{ amountCents: number; currency: string }[]>().notNull().default([]),
  aiStatus: text('ai_status').$type<'none' | 'done'>().notNull().default('none'),
  aiExplanation: text('ai_explanation'),
  aiProposals: jsonb('ai_proposals').$type<PurchaseSuggestionAiProposal[]>(),
  aiModel: text('ai_model'),
  aiRequestedBy: uuid('ai_requested_by'),
  aiRequestedAt: tstz('ai_requested_at'),
  aiAmountCents: bigint('ai_amount_cents', { mode: 'number' }),
  aiCurrency: char('ai_currency', { length: 3 }),
  decidedAt: tstz('decided_at'),
  decidedBy: uuid('decided_by'),
  dismissReason: text('dismiss_reason'),
  orderIds: uuid('order_ids').array().notNull().default([]),
});
