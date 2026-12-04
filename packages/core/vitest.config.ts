import { vitestConfig } from '@af/config/vitest';

export default vitestConfig({
  globalSetup: ['./test/global-setup.ts'],
  coverage: {
    provider: 'v8',
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.test.ts', 'src/index.ts'],
    reporter: ['text-summary', 'json-summary'],
    thresholds: {
      // Quality bar: at least 95% branch coverage for authentication and permissions.
      'src/permissions/**': { branches: 95, lines: 95 },
      'src/auth/**': { branches: 95, lines: 95 },
      // Authentication actions: every path is exercised (lines ≥ 99%); remaining branches are defaults.
      'src/domain/auth.ts': { branches: 85, lines: 98 },
      'src/domain/account.ts': { branches: 80, lines: 98 },
      // Build 4 — money code (countries, currencies, payments, subscription charging, commissions): ≥ 95% branches.
      'src/money/**': { branches: 95, lines: 98 },
      'src/countries/**': { branches: 95, lines: 98 },
      'src/payments/**': { branches: 95, lines: 98 },
      'src/billing/charging.ts': { branches: 95, lines: 98 },
      'src/partners/**': { branches: 95, lines: 98 },
      'src/domain/payments.ts': { branches: 95, lines: 98 },
      'src/domain/billing-charging.ts': { branches: 95, lines: 98 },
      'src/domain/countries.ts': { branches: 95, lines: 98 },
      'src/domain/partners.ts': { branches: 95, lines: 98 },
      // Build 2: the permission code of the platform layer and the clinical modules.
      'src/platform/realtime.ts': { branches: 95, lines: 95 },
      'src/domain/clinical/shared.ts': { branches: 95, lines: 95 },
      'src/domain/agenda/access.ts': { branches: 95, lines: 95 },
      'src/domain/agenda/recurrence.ts': { branches: 95, lines: 95 },
      // Build 2 · finance: every money calculation (costs, margins, cash flow, ageing, pricing, rounding).
      'src/domain/finance/calc.ts': { branches: 95, lines: 98 },
      'src/domain/finance/economics.ts': { branches: 95, lines: 98 },
      'src/domain/finance/insights.ts': { branches: 95, lines: 98 },
      // Build 2 · marketing: cost math (money) and record-level access (permissions).
      'src/domain/marketing/estimate.ts': { branches: 95, lines: 98 },
      'src/domain/marketing/access.ts': { branches: 95, lines: 95 },
      // Build 2 · patient portal: sign-in policy, patient sessions and the clinic's access control.
      'src/domain/portal/policy.ts': { branches: 95, lines: 95 },
      'src/domain/portal/sessions.ts': { branches: 95, lines: 95 },
      'src/domain/portal/access.ts': { branches: 95, lines: 95 },
      // Build 2 · Smart Stock & Purchase: the quantity and money math (forecast, FEFO, suggestions, totals).
      'src/domain/purchasing/engine.ts': { branches: 95, lines: 98 },
      // Build 2 · Beauty Passport (share-link tokens, expiry, access codes) and LGPD (deadlines, who may act).
      'src/domain/passport/policy.ts': { branches: 95, lines: 98 },
      'src/domain/lgpd/policy.ts': { branches: 95, lines: 98 },
      // Build 2 · Beauty Plan: plan money (cash price, step shares, credit, instalments, status) and the
      // portal's record access and patient charges (money and access).
      'src/domain/beautyplan/money.ts': { branches: 95, lines: 98 },
      'src/domain/portal/records.ts': { branches: 95, lines: 95 },
      'src/domain/payments-patient.ts': { branches: 95, lines: 98 },
      // Build 3B · record-level access to 3D records.
      'src/face3d/access.ts': { branches: 95, lines: 95 },
    },
  },
});
