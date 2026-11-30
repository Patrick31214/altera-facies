import type { UiMessages } from './types';

export const ptBR: UiMessages = {
  common: {
    close: 'Fechar',
    loading: 'Carregando',
    comingSoon: 'Em breve',
    comingSoonDescription: 'Este recurso ainda está sendo construído.',
    saved: 'Alterações salvas',
    noResults: 'Nenhum resultado',
    noResultsDescription: 'Nada encontrado com os filtros atuais.',
    required: 'obrigatório',
    optional: 'opcional',
    clear: 'Limpar',
    moreActions: 'Mais ações',
    skipToContent: 'Pular para o conteúdo',
    openMenu: 'Abrir menu',
    closeMenu: 'Fechar menu',
  },
  table: {
    loadMore: 'Carregar mais',
    loadingMore: 'Carregando mais',
    loadingRows: 'Carregando registros',
    rowsLoaded: '{count} registros exibidos',
    openRow: 'Abrir',
  },
  toast: {
    region: 'Notificações',
    close: 'Fechar notificação',
    errorDefault: 'Não foi possível concluir. Tente novamente.',
  },
  simulation: {
    watermark: 'simulação ilustrativa',
  },
  estimated: {
    label: 'projeção estimada · educacional',
    description:
      'Estruturas ajustadas ao rosto para fins educacionais. Não identificam vasos reais nem garantem segurança de aplicação.',
  },
  chat: {
    aiLabel: 'automática · {agent}',
    aiLabelGeneric: 'resposta automática',
    quickReplies: 'Respostas rápidas',
    sent: 'Enviada',
    delivered: 'Entregue',
    read: 'Lida',
  },
  date: {
    choose: 'Escolher data',
    openCalendar: 'Abrir calendário',
    previousMonth: 'Mês anterior',
    nextMonth: 'Próximo mês',
    previousYear: 'Ano anterior',
    nextYear: 'Próximo ano',
    today: 'Hoje',
    placeholder: 'dd/mm/aaaa',
    invalid: 'Data inválida',
    outOfRange: 'Data fora do intervalo permitido',
    calendar: 'Calendário',
  },
  select: {
    placeholder: 'Selecionar…',
  },
  search: {
    placeholder: 'Buscar…',
    clear: 'Limpar busca',
  },
  copilot: {
    placeholder: 'Pergunte ao Copilot…',
    open: 'Abrir o Copilot',
    voice: 'Perguntar por voz',
  },
  layer: {
    opacity: 'Opacidade de {layer}',
    visibility: 'Mostrar {layer}',
  },
  chart: {
    summary: '{label}: {count} pontos, de {first} a {last}; mínimo {min}, máximo {max}.',
    trend: 'Tendência',
    trendUp: 'em alta',
    trendDown: 'em queda',
    trendFlat: 'estável',
    period: 'Período',
    value: 'Valor',
  },
  progress: {
    usedOfLimit: '{used} de {limit}',
    overLimit: 'Limite atingido',
  },
  nav: {
    main: 'Navegação principal',
    tabs: 'Navegação inferior',
    breadcrumbs: 'Caminho',
  },
  password: {
    show: 'Mostrar senha',
    hide: 'Ocultar senha',
  },
  money: {
    hint: 'Valor em {currency}',
  },
};
