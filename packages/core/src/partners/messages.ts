import { L, registerMessages } from '../i18n/index';

/** Server texts of the partner program (Build 4): invitation e-mail and validation messages. */
registerMessages({
  'partners.invitation.title.partner': L('Parceiro', 'Partner', 'Socio'),
  'partners.invitation.title.affiliate': L('Afiliado', 'Affiliate', 'Afiliado'),
  'email.partner_invitation.subject': L('Convite para o programa de parceiros · {brand}', 'Invitation to the partner program · {brand}', 'Invitación al programa de socios · {brand}'),
  'email.partner_invitation.body': L(
    'Olá {name},\n\nVocê foi convidado(a) para o programa de parceiros do {brand}: seus links de indicação, comissões e repasses ficam no seu portal.\n\nCrie seu acesso pelo link abaixo (válido até {expires}):\n{link}\n\nDepois, o portal fica em {portal}.\n\nSe você não esperava este convite, ignore esta mensagem.',
    'Hello {name},\n\nYou have been invited to the {brand} partner program: your referral links, commissions and payouts live in your portal.\n\nCreate your access with the link below (valid until {expires}):\n{link}\n\nAfterwards, the portal is at {portal}.\n\nIf you were not expecting this invitation, ignore this message.',
    'Hola {name},\n\nUsted fue invitado(a) al programa de socios de {brand}: sus enlaces de referido, comisiones y pagos están en su portal.\n\nCree su acceso con el enlace de abajo (válido hasta {expires}):\n{link}\n\nDespués, el portal está en {portal}.\n\nSi no esperaba esta invitación, ignore este mensaje.',
  ),
  'validation.commission_duration': L('Regras únicas não têm duração em meses.', 'One-off rules have no duration in months.', 'Las reglas únicas no tienen duración en meses.'),
  'validation.tier_min_sales': L('Cada faixa precisa de um número de vendas a partir de 1.', 'Each tier needs a number of sales from 1.', 'Cada nivel necesita un número de ventas desde 1.'),
  'validation.tier_order': L('As faixas devem ter números de vendas crescentes.', 'Tiers must have increasing numbers of sales.', 'Los niveles deben tener números de ventas crecientes.'),
  'validation.tier_rate': L('Cada faixa precisa de um valor do mesmo tipo da regra.', 'Each tier needs a value of the rule’s kind.', 'Cada nivel necesita un valor del tipo de la regla.'),
  'validation.pix_key': L('Chave Pix inválida.', 'Invalid Pix key.', 'Clave Pix inválida.'),
});
