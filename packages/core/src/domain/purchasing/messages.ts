import { L, registerMessages } from '../../i18n/index';
import { defineNotificationCategory } from '../../platform/notifications';

/** Server texts and notification categories of Smart Stock & Purchase. */
registerMessages({
  'permissions.module.stock': L('Estoque', 'Stock', 'Inventario'),
  'permissions.module.purchasing': L('Compras', 'Purchasing', 'Compras'),
});

/** The hard safety rule: hyaluronidase below its minimum in a unit that stocks hyaluronic-acid products. */
export const HYALURONIDASE_CATEGORY = defineNotificationCategory({
  key: 'stock.hyaluronidase_low',
  label: L(
    'Hialuronidase abaixo do mínimo',
    'Hyaluronidase below minimum',
    'Hialuronidasa por debajo del mínimo',
  ),
  description: L(
    'Quando a hialuronidase de uma unidade que usa ácido hialurônico fica abaixo do mínimo. Avisa primeiro o responsável e, sem resposta, todos que cuidam dos alertas de estoque.',
    'When the hyaluronidase of a unit that uses hyaluronic acid falls below its minimum. The person responsible is told first; without an answer, everyone who handles stock alerts.',
    'Cuando la hialuronidasa de una unidad que usa ácido hialurónico queda por debajo del mínimo. Se avisa primero al responsable y, sin respuesta, a todos los que gestionan las alertas de stock.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  required: true,
  urgent: true,
  pushPrivacy: 'full',
});

/** Lots expiring within the unit's thresholds, and expired lots still in stock (blocked for use). */
export const EXPIRY_CATEGORY = defineNotificationCategory({
  key: 'stock.expiry',
  label: L('Validade de lotes', 'Lot expiry', 'Vencimiento de lotes'),
  description: L(
    'Lotes que vencem em breve (90, 60 e 30 dias, conforme a unidade) e lotes vencidos ainda em estoque.',
    'Lots expiring soon (90, 60 and 30 days, as set by the unit) and expired lots still in stock.',
    'Lotes que vencen pronto (90, 60 y 30 días, según la unidad) y lotes vencidos aún en stock.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'full',
});

/** A product below its minimum stock. */
export const MINIMUM_CATEGORY = defineNotificationCategory({
  key: 'stock.below_minimum',
  label: L('Estoque abaixo do mínimo', 'Stock below minimum', 'Stock por debajo del mínimo'),
  description: L(
    'Quando um produto fica abaixo do estoque mínimo da unidade.',
    'When a product falls below the unit’s minimum stock.',
    'Cuando un producto queda por debajo del stock mínimo de la unidad.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'full',
});
