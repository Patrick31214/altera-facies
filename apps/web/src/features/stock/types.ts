import type { paths } from '@af/sdk';

type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } }
  ? Json<R>
  : T extends { responses: { 201: infer R } }
    ? Json<R>
    : never;

/** Shapes of the stock and purchasing API (generated from the action registry's OpenAPI). */
export type Overview = Ok<paths['/stock/overview']['get']>;
export type OverviewItem = Overview['items'][number];
export type HyaluronidaseCard = Overview['hyaluronidase'];
export type StockLocation = Overview['locations'][number];
export type LotList = Ok<paths['/stock/lots']['get']>;
export type Lot = LotList['items'][number];
export type LotDetail = Ok<paths['/stock/lots/{lotId}']['get']>;
export type Movement = LotDetail['movements'][number];
export type Forecast = Ok<paths['/stock/products/{productId}/forecast']['get']>;
export type FefoPick = Ok<paths['/stock/products/{productId}/fefo']['get']>;
export type FefoLot = FefoPick['lots'][number];
export type Product = Ok<paths['/products/{productId}']['get']>;
export type ProductList = Ok<paths['/products']['get']>;
export type CatalogProduct = ProductList['items'][number];
export type ArchivedProduct = Ok<paths['/products/archived']['get']>['items'][number];
export type Rule = Ok<paths['/stock/rules']['get']>['items'][number];
export type Settings = Ok<paths['/stock/settings']['get']>;
export type Alert = Ok<paths['/stock/alerts']['get']>['items'][number];
export type SupplierList = Ok<paths['/purchasing/suppliers']['get']>;
export type Supplier = SupplierList['items'][number];
export type SupplierDetail = Ok<paths['/purchasing/suppliers/{supplierId}']['get']>;
export type SupplierProduct = SupplierDetail['products'][number];
export type OrderList = Ok<paths['/purchasing/orders']['get']>;
export type OrderSummary = OrderList['items'][number];
export type Order = Ok<paths['/purchasing/orders/{orderId}']['get']>;
export type OrderLine = Order['lines'][number];
export type OrderStatus = OrderSummary['status'];
export type SuggestionList = Ok<paths['/purchasing/suggestions']['get']>;
export type SuggestionSummary = SuggestionList['items'][number];
export type Suggestion = Ok<paths['/purchasing/suggestions/{suggestionId}']['get']>;
export type SuggestionLine = Suggestion['lines'][number];
export type Money = { amountCents: number; currency: string };

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PRODUCT_KINDS = [
  'toxin',
  'filler',
  'biostimulator',
  'hyaluronidase',
  'skinbooster',
  'anesthetic',
  'other',
] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];
export const STOCK_UNITS = ['U', 'ml', 'vial'] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];
export const ORDER_STATUSES = [
  'draft',
  'sent',
  'partially_received',
  'received',
  'closed',
  'cancelled',
] as const;

/** Tabs of /estoque; the pt-BR slug lives in `?aba=`. */
export const STOCK_TABS = [
  'visao',
  'lotes',
  'pedidos',
  'sugestoes',
  'fornecedores',
  'produtos',
  'alertas',
] as const;
export type StockTab = (typeof STOCK_TABS)[number];

/** `?status=` of the overview (pt-BR slugs) → the API filter. */
export const OVERVIEW_FILTERS = {
  atencao: 'attention',
  'abaixo-do-minimo': 'below_minimum',
  repor: 'reorder',
  vencendo: 'expiring',
  vencidos: 'expired',
  'em-falta': 'out',
} as const;
export type OverviewFilterSlug = keyof typeof OVERVIEW_FILTERS;

/**
 * `?validade=` of the lots tab: expired lots, or lots expiring within N days. The tab offers 30/60/90,
 * but an alert of a unit with other thresholds (7, 15, 120, 180 days) links its own N, kept as is.
 */
export const EXPIRY_FILTERS = ['30', '60', '90', 'vencidos'] as const;
export type ExpiryFilter = 'vencidos' | `${number}`;

/** `?situacao=` of the orders tab (pt-BR slugs) → the API status. */
export const ORDER_FILTERS = {
  abertos: 'open',
  atrasados: 'overdue',
  rascunho: 'draft',
  enviados: 'sent',
  parciais: 'partially_received',
  recebidos: 'received',
  fechados: 'closed',
  cancelados: 'cancelled',
} as const;
export type OrderFilterSlug = keyof typeof ORDER_FILTERS;

/** `?situacao=` of the alerts tab. */
export const ALERT_FILTERS = {
  ativos: 'active',
  abertos: 'open',
  assumidos: 'acknowledged',
  resolvidos: 'resolved',
} as const;
export type AlertFilterSlug = keyof typeof ALERT_FILTERS;

/** Actions of the lot sheet (`?acao=`). */
export const LOT_ACTIONS = ['ajustar', 'descartar', 'transferir', 'status'] as const;
export type LotAction = (typeof LOT_ACTIONS)[number];

const pick = <T extends string>(values: readonly T[], v: string | null | undefined, fallback: T): T =>
  (values as readonly string[]).includes(v ?? '') ? (v as T) : fallback;
const pickOrNull = <T extends string>(values: readonly T[], v: string | null | undefined): T | null =>
  (values as readonly string[]).includes(v ?? '') ? (v as T) : null;

export const parseTab = (v: string | null | undefined): StockTab => pick(STOCK_TABS, v, 'visao');
export const parseKind = (v: string | null | undefined): ProductKind | null => pickOrNull(PRODUCT_KINDS, v);
export const parseOverviewFilter = (v: string | null | undefined): OverviewFilterSlug | null =>
  pickOrNull(Object.keys(OVERVIEW_FILTERS) as OverviewFilterSlug[], v);
export const parseExpiry = (v: string | null | undefined): ExpiryFilter | null => {
  if (v === 'vencidos') return v;
  if (!v || !/^\d{1,3}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= 365 ? `${n}` : null;
};
export const parseOrderFilter = (v: string | null | undefined): OrderFilterSlug =>
  pick(Object.keys(ORDER_FILTERS) as OrderFilterSlug[], v, 'abertos');
export const parseAlertFilter = (v: string | null | undefined): AlertFilterSlug =>
  pick(Object.keys(ALERT_FILTERS) as AlertFilterSlug[], v, 'ativos');
export const parseLotAction = (v: string | null | undefined): LotAction | null => pickOrNull(LOT_ACTIONS, v);
export const parseUuid = (v: string | null | undefined): string | null => (v && UUID.test(v) ? v : null);

/** Links of the module (the same ones the API puts in notifications and the Daily Briefing). */
export const HREF = {
  home: '/estoque',
  tab: (tab: StockTab) => (tab === 'visao' ? '/estoque' : `/estoque?aba=${tab}`),
  lot: (id: string, action?: LotAction) => `/estoque/lotes/${id}${action ? `?acao=${action}` : ''}`,
  receive: (productId?: string) => `/estoque/receber${productId ? `?produto=${productId}` : ''}`,
  product: (id: string) => `/estoque/produtos/${id}`,
  newProduct: '/estoque/produtos/novo',
  supplier: (id: string) => `/estoque/fornecedores/${id}`,
  newSupplier: '/estoque/fornecedores/novo',
  order: (id: string, receive = false) => `/estoque/pedidos/${id}${receive ? '?acao=receber' : ''}`,
  newOrder: (supplierId?: string) => `/estoque/pedidos/novo${supplierId ? `?fornecedor=${supplierId}` : ''}`,
  suggestion: (id: string) => `/estoque/sugestoes/${id}`,
  settings: '/estoque/configuracoes',
} as const;

/** Keeps the list's query (tab, filters) on an overlay URL so closing returns to the same view. */
export function withQuery(href: string, query: string): string {
  if (!query) return href;
  return href.includes('?') ? `${href}&${query}` : `${href}?${query}`;
}

/** The parent of an overlay opened directly: the list with the query it was opened from. */
export function parentOf(params: URLSearchParams, own: readonly string[] = []): string {
  const p = new URLSearchParams(params.toString());
  for (const k of ['acao', 'produto', 'fornecedor', ...own]) p.delete(k);
  const q = p.toString();
  return q ? `/estoque?${q}` : '/estoque';
}
