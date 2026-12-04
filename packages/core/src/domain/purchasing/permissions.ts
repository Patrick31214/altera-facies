import { ALL, C, L, O, P, at, type ModulePermissions } from '../../permissions/build2-types';

/**
 * Smart Stock & Purchase: suppliers, stock alerts, purchase orders, receiving: permissions (merged
 * into the catalog by catalog-build2.ts). Reading stock, lots and products stays on the clinical
 * core's `stock.*` keys; these keys gate purchasing, rules, alerts, settings and suggestions.
 */
const SUPPLIER_READ = 'purchasing.supplier.read';
const SUPPLIER_MANAGE = 'purchasing.supplier.manage';
const ORDER_READ = 'purchasing.order.read';
const ORDER_WRITE = 'purchasing.order.write';
const ORDER_SEND = 'purchasing.order.send';
const ORDER_RECEIVE = 'purchasing.order.receive';
const ORDER_CANCEL = 'purchasing.order.cancel';
const SUGGESTION_READ = 'purchasing.suggestion.read';
const SUGGESTION_GENERATE = 'purchasing.suggestion.generate';
const SUGGESTION_AI = 'purchasing.suggestion.ai';
const RULE_MANAGE = 'stock.rule.manage';
const ALERT_READ = 'stock.alert.read';
const ALERT_MANAGE = 'stock.alert.manage';
const SETTINGS_MANAGE = 'stock.settings.manage';
const PRODUCT_ARCHIVE = 'stock.product.archive';

export const PURCHASING_PERMISSIONS = {
  SUPPLIER_READ,
  SUPPLIER_MANAGE,
  ORDER_READ,
  ORDER_WRITE,
  ORDER_SEND,
  ORDER_RECEIVE,
  ORDER_CANCEL,
  SUGGESTION_READ,
  SUGGESTION_GENERATE,
  SUGGESTION_AI,
  RULE_MANAGE,
  ALERT_READ,
  ALERT_MANAGE,
  SETTINGS_MANAGE,
  PRODUCT_ARCHIVE,
} as const;

export const permissions: ModulePermissions = {
  defs: [
    [
      SUPPLIER_READ,
      ALL,
      L('Ver fornecedores e preços', 'View suppliers and prices', 'Ver proveedores y precios'),
    ],
    [
      SUPPLIER_MANAGE,
      [P, O],
      L(
        'Cadastrar, editar e arquivar fornecedores',
        'Register, edit and archive suppliers',
        'Registrar, editar y archivar proveedores',
      ),
    ],
    [ORDER_READ, ALL, L('Ver pedidos de compra', 'View purchase orders', 'Ver pedidos de compra')],
    [
      ORDER_WRITE,
      ALL,
      L(
        'Criar e editar pedidos de compra (rascunho)',
        'Create and edit purchase orders (draft)',
        'Crear y editar pedidos de compra (borrador)',
      ),
    ],
    [
      ORDER_SEND,
      ALL,
      L(
        'Enviar pedidos de compra ao fornecedor',
        'Send purchase orders to the supplier',
        'Enviar pedidos de compra al proveedor',
      ),
    ],
    [
      ORDER_RECEIVE,
      ALL,
      L(
        'Receber pedidos de compra (lotes, validade e nota fiscal)',
        'Receive purchase orders (lots, expiry and invoice)',
        'Recibir pedidos de compra (lotes, vencimiento y factura)',
      ),
    ],
    [
      ORDER_CANCEL,
      ALL,
      L(
        'Cancelar, encerrar, arquivar e restaurar pedidos de compra',
        'Cancel, close, archive and restore purchase orders',
        'Cancelar, cerrar, archivar y restaurar pedidos de compra',
      ),
    ],
    [
      SUGGESTION_READ,
      ALL,
      L('Ver sugestões de compra', 'View purchase suggestions', 'Ver sugerencias de compra'),
    ],
    [
      SUGGESTION_GENERATE,
      ALL,
      L(
        'Gerar sugestões de compra e transformá-las em pedidos',
        'Generate purchase suggestions and turn them into orders',
        'Generar sugerencias de compra y convertirlas en pedidos',
      ),
    ],
    [
      SUGGESTION_AI,
      ALL,
      L(
        'Pedir a explicação da IA para uma sugestão de compra (consome créditos de IA)',
        'Ask the AI to explain a purchase suggestion (uses AI credits)',
        'Pedir la explicación de la IA para una sugerencia de compra (consume créditos de IA)',
      ),
    ],
    [
      RULE_MANAGE,
      ALL,
      L(
        'Definir estoque mínimo e ponto de reposição',
        'Set minimum stock and reorder points',
        'Definir stock mínimo y punto de reposición',
      ),
    ],
    [
      ALERT_READ,
      ALL,
      L(
        'Ver alertas de estoque (validade, mínimo, hialuronidase)',
        'View stock alerts (expiry, minimum, hyaluronidase)',
        'Ver alertas de stock (vencimiento, mínimo, hialuronidasa)',
      ),
    ],
    [
      ALERT_MANAGE,
      ALL,
      L(
        'Receber e assumir alertas de estoque (com escalonamento)',
        'Receive and take on stock alerts (with escalation)',
        'Recibir y asumir alertas de stock (con escalamiento)',
      ),
    ],
    [
      SETTINGS_MANAGE,
      [P, O, C],
      L(
        'Configurar o estoque da unidade (responsável pela hialuronidase, alertas)',
        'Configure the unit’s stock (hyaluronidase lead, alerts)',
        'Configurar el stock de la unidad (responsable de la hialuronidasa, alertas)',
      ),
    ],
    [
      PRODUCT_ARCHIVE,
      [P, O],
      L('Arquivar e restaurar produtos', 'Archive and restore products', 'Archivar y restaurar productos'),
      { sensitive: true },
    ],
  ],
  roles: {
    unit_manager: at('clinic', [
      SUPPLIER_READ,
      ORDER_READ,
      ORDER_WRITE,
      ORDER_SEND,
      ORDER_RECEIVE,
      ORDER_CANCEL,
      SUGGESTION_READ,
      SUGGESTION_GENERATE,
      SUGGESTION_AI,
      RULE_MANAGE,
      ALERT_READ,
      ALERT_MANAGE,
      SETTINGS_MANAGE,
    ]),
    professional: at('clinic', [ALERT_READ]),
    reception: at('clinic', [SUPPLIER_READ, ORDER_READ, ORDER_RECEIVE, ALERT_READ]),
    finance: at('organization', [SUPPLIER_READ, SUPPLIER_MANAGE, ORDER_READ, SUGGESTION_READ]),
  },
};
