/** The worker side of Smart Stock & Purchase: the stock watch (see ./watch.ts). */
export {
  checkClinicStock,
  escalateStockAlerts,
  EXPIRY_SWEEP_JOB,
  STOCK_CHECK_JOB,
  STOCK_WATCH_JOB,
  sweepStockClinics,
  type StockCheckResult,
} from './watch';
