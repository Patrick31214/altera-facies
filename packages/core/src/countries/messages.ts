import { L, registerMessages } from '../i18n/index';

/** Server texts of Build 4 (countries, payments, growth and network): errors and validation. */
registerMessages({
  'errors.country_not_ready': L('O país ainda não está pronto para vendas: veja o que falta.', 'The country is not ready for sale yet: see what is missing.', 'El país aún no está listo para la venta: vea lo que falta.'),
  'errors.country_not_for_sale': L('A plataforma ainda não está disponível neste país.', 'The platform is not available in this country yet.', 'La plataforma aún no está disponible en este país.'),
  'errors.currency_mismatch': L('A moeda não corresponde à do país.', 'The currency does not match the country’s.', 'La moneda no coincide con la del país.'),
  'errors.provider_unavailable': L('Este provedor de pagamentos não está disponível aqui.', 'This payment provider is not available here.', 'Este proveedor de pagos no está disponible aquí.'),
  'errors.payment_failed': L('O pagamento não foi aprovado.', 'The payment was not approved.', 'El pago no fue aprobado.'),
  'errors.payment_provider_error': L('O provedor de pagamentos não respondeu. Tente novamente em instantes.', 'The payment provider did not respond. Try again shortly.', 'El proveedor de pagos no respondió. Intente de nuevo en instantes.'),
  'errors.webhook_invalid': L('Notificação de pagamento inválida.', 'Invalid payment notification.', 'Notificación de pago inválida.'),
  'errors.receiving_account_required': L('Conecte uma conta de recebimento para cobrar pacientes.', 'Connect a receiving account to charge patients.', 'Conecte una cuenta de cobro para cobrar a los pacientes.'),
  'errors.refund_not_allowed': L('Este pagamento não pode ser estornado.', 'This payment cannot be refunded.', 'Este pago no puede reembolsarse.'),
  'errors.self_referral': L('Indicações para si mesmo não geram comissão.', 'Self-referrals do not earn commission.', 'Las autorreferencias no generan comisión.'),
  'errors.invalid_state': L('Esta ação não é possível no estado atual.', 'This action is not possible in the current state.', 'Esta acción no es posible en el estado actual.'),
  'validation.country': L('País inválido.', 'Invalid country.', 'País inválido.'),
  'validation.currency': L('Moeda inválida.', 'Invalid currency.', 'Moneda inválida.'),
  'validation.tax_id': L('Número fiscal inválido.', 'Invalid tax ID.', 'Número fiscal inválido.'),
  'validation.tax_id_type': L('Tipo de documento fiscal inválido para este país.', 'Invalid tax ID type for this country.', 'Tipo de documento fiscal inválido para este país.'),
  'validation.postal_code': L('Código postal inválido.', 'Invalid postal code.', 'Código postal inválido.'),
  'validation.region': L('Estado ou região inválidos.', 'Invalid state or region.', 'Estado o región inválidos.'),
  'validation.provider': L('Provedor de pagamento indisponível para este país ou finalidade.', 'Payment provider unavailable for this country or purpose.', 'Proveedor de pago no disponible para este país o finalidad.'),
  'validation.payment_method': L('Nenhum meio de pagamento disponível para esta cobrança.', 'No payment method available for this charge.', 'Ningún medio de pago disponible para este cobro.'),
  'validation.time_zone': L('Fuso horário inválido para este país.', 'Invalid time zone for this country.', 'Zona horaria inválida para este país.'),
});

registerMessages({
  'permissions.module.reference': L('Consultas (países e formatos)', 'Reference data (countries and formats)', 'Consultas (países y formatos)'),
  'permissions.module.payments': L('Pagamentos e recebimentos', 'Payments and receivables', 'Pagos y cobros'),
  'permissions.module.partner': L('Portal do parceiro', 'Partner portal', 'Portal del socio'),
  'permissions.module.sales': L('Vendas', 'Sales', 'Ventas'),
  'permissions.module.support': L('Suporte', 'Support', 'Soporte'),
  'permissions.module.help': L('Central de ajuda', 'Help center', 'Centro de ayuda'),
});
