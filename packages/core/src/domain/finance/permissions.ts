import { ALL, ALL_OWN, at, L, O, P, type ModulePermissions } from '../../permissions/build2-types';

/**
 * Finance AI and Smart Pricing: permissions (merged into the catalog by catalog-build2.ts).
 * Default deny: every view, change and export has its own key. Views held over one unit show that
 * unit; organization grants also see every unit together. Prices are organization-wide, so pricing
 * keys exist only at organization level.
 */
const REVENUE_READ = 'finance.revenue.read';
const COST_READ = 'finance.cost.read';
const CASHFLOW_READ = 'finance.cashflow.read';
const RECEIVABLE_READ = 'finance.receivable.read';
const RECEIVABLE_RESOLVE = 'finance.receivable.resolve';
const EXPENSE_READ = 'finance.expense.read';
const EXPENSE_MANAGE = 'finance.expense.manage';
const SETTINGS_READ = 'finance.settings.read';
const SETTINGS_MANAGE = 'finance.settings.manage';
const PRICING_READ = 'finance.pricing.read';
const PRICING_GENERATE = 'finance.pricing.generate';
const PRICING_EXPLAIN = 'finance.pricing.explain';
const PRICING_CONFIRM = 'finance.pricing.confirm';
const EXPORT = 'finance.export.create';
const PATIENT_READ = 'finance.patient.read';

export const FINANCE_PERMISSIONS = {
  REVENUE_READ,
  COST_READ,
  CASHFLOW_READ,
  RECEIVABLE_READ,
  RECEIVABLE_RESOLVE,
  EXPENSE_READ,
  EXPENSE_MANAGE,
  SETTINGS_READ,
  SETTINGS_MANAGE,
  PRICING_READ,
  PRICING_GENERATE,
  PRICING_EXPLAIN,
  PRICING_CONFIRM,
  EXPORT,
  PATIENT_READ,
} as const;

const ORG_ONLY = [P, O] as const;

export const permissions: ModulePermissions = {
  defs: [
    [
      REVENUE_READ,
      ALL,
      L(
        'Ver receitas (por período, unidade, profissional e procedimento)',
        'View revenue (by period, unit, professional and procedure)',
        'Ver ingresos (por período, unidad, profesional y procedimiento)',
      ),
    ],
    [
      COST_READ,
      ALL,
      L(
        'Ver custos e margens por procedimento',
        'View costs and margins per procedure',
        'Ver costos y márgenes por procedimiento',
      ),
    ],
    [CASHFLOW_READ, ALL, L('Ver o fluxo de caixa', 'View the cash flow', 'Ver el flujo de caja')],
    [
      RECEIVABLE_READ,
      ALL,
      L(
        'Ver contas a receber e atrasos',
        'View receivables and overdue amounts',
        'Ver cuentas por cobrar y atrasos',
      ),
    ],
    [
      RECEIVABLE_RESOLVE,
      ALL,
      L(
        'Dar baixa em recebíveis (recebido por fora ou perda)',
        'Settle receivables (paid outside or written off)',
        'Dar de baja cuentas por cobrar (cobrado por fuera o pérdida)',
      ),
      { sensitive: true },
    ],
    [EXPENSE_READ, ALL, L('Ver despesas', 'View expenses', 'Ver gastos')],
    [
      EXPENSE_MANAGE,
      ALL,
      L(
        'Lançar, editar, arquivar e restaurar despesas',
        'Record, edit, archive and restore expenses',
        'Registrar, editar, archivar y restaurar gastos',
      ),
    ],
    [
      SETTINGS_READ,
      ALL,
      L(
        'Ver as configurações financeiras e os custos por hora',
        'View finance settings and hourly costs',
        'Ver la configuración financiera y los costos por hora',
      ),
    ],
    [
      SETTINGS_MANAGE,
      ALL,
      L(
        'Definir custos por hora, margens-alvo e faixas de mercado',
        'Set hourly costs, target margins and market bands',
        'Definir costos por hora, márgenes objetivo y rangos de mercado',
      ),
    ],
    [
      PRICING_READ,
      ORG_ONLY,
      L('Ver sugestões de preço', 'View price suggestions', 'Ver sugerencias de precio'),
    ],
    [
      PRICING_GENERATE,
      ORG_ONLY,
      L('Calcular sugestões de preço', 'Calculate price suggestions', 'Calcular sugerencias de precio'),
    ],
    [
      PRICING_EXPLAIN,
      ORG_ONLY,
      L(
        'Pedir à IA a explicação de uma sugestão de preço (tem custo)',
        'Ask the AI to explain a price suggestion (has a cost)',
        'Pedir a la IA la explicación de una sugerencia de precio (tiene costo)',
      ),
    ],
    [
      PRICING_CONFIRM,
      ORG_ONLY,
      L(
        'Confirmar sugestões e alterar o preço dos procedimentos',
        'Confirm suggestions and change procedure prices',
        'Confirmar sugerencias y cambiar el precio de los procedimientos',
      ),
      { sensitive: true },
    ],
    [
      EXPORT,
      ALL,
      L(
        'Exportar relatórios financeiros (CSV)',
        'Export finance reports (CSV)',
        'Exportar informes financieros (CSV)',
      ),
    ],
    [
      PATIENT_READ,
      ALL_OWN,
      L(
        'Ver cobranças, pagamentos e saldo do paciente',
        'View the patient’s charges, payments and balance',
        'Ver cobros, pagos y saldo del paciente',
      ),
    ],
  ],
  roles: {
    finance: at('organization', [
      REVENUE_READ,
      COST_READ,
      CASHFLOW_READ,
      RECEIVABLE_READ,
      RECEIVABLE_RESOLVE,
      EXPENSE_READ,
      EXPENSE_MANAGE,
      SETTINGS_READ,
      SETTINGS_MANAGE,
      PRICING_READ,
      PRICING_GENERATE,
      PRICING_EXPLAIN,
      EXPORT,
      PATIENT_READ,
    ]),
    unit_manager: at('clinic', [
      REVENUE_READ,
      COST_READ,
      CASHFLOW_READ,
      RECEIVABLE_READ,
      EXPENSE_READ,
      EXPENSE_MANAGE,
      SETTINGS_READ,
      EXPORT,
      PATIENT_READ,
    ]),
    reception: at('clinic', [RECEIVABLE_READ, PATIENT_READ]),
    professional: at('own', [PATIENT_READ]),
  },
};
