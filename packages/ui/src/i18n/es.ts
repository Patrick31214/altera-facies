import type { UiMessages } from './types';

export const es: UiMessages = {
  common: {
    close: 'Cerrar',
    loading: 'Cargando',
    comingSoon: 'Próximamente',
    comingSoonDescription: 'Esta función aún se está construyendo.',
    saved: 'Cambios guardados',
    noResults: 'Sin resultados',
    noResultsDescription: 'Nada coincide con los filtros actuales.',
    required: 'obligatorio',
    optional: 'opcional',
    clear: 'Limpiar',
    moreActions: 'Más acciones',
    skipToContent: 'Saltar al contenido',
    openMenu: 'Abrir menú',
    closeMenu: 'Cerrar menú',
  },
  table: {
    loadMore: 'Cargar más',
    loadingMore: 'Cargando más',
    loadingRows: 'Cargando registros',
    rowsLoaded: '{count} registros mostrados',
    openRow: 'Abrir',
  },
  toast: {
    region: 'Notificaciones',
    close: 'Cerrar notificación',
    errorDefault: 'No se pudo completar. Inténtalo de nuevo.',
  },
  simulation: {
    watermark: 'simulación ilustrativa',
  },
  estimated: {
    label: 'proyección estimada · educativa',
    description:
      'Estructuras ajustadas al rostro con fines educativos. No identifican vasos reales ni garantizan la seguridad de la aplicación.',
  },
  chat: {
    aiLabel: 'automática · {agent}',
    aiLabelGeneric: 'respuesta automática',
    quickReplies: 'Respuestas rápidas',
    sent: 'Enviado',
    delivered: 'Entregado',
    read: 'Leído',
  },
  date: {
    choose: 'Elegir fecha',
    openCalendar: 'Abrir calendario',
    previousMonth: 'Mes anterior',
    nextMonth: 'Mes siguiente',
    previousYear: 'Año anterior',
    nextYear: 'Año siguiente',
    today: 'Hoy',
    placeholder: 'dd/mm/aaaa',
    invalid: 'Fecha no válida',
    outOfRange: 'Fecha fuera del intervalo permitido',
    calendar: 'Calendario',
  },
  select: {
    placeholder: 'Seleccionar…',
  },
  search: {
    placeholder: 'Buscar…',
    clear: 'Limpiar búsqueda',
  },
  copilot: {
    placeholder: 'Pregunta al Copilot…',
    open: 'Abrir el Copilot',
    voice: 'Preguntar por voz',
  },
  layer: {
    opacity: 'Opacidad de {layer}',
    visibility: 'Mostrar {layer}',
  },
  chart: {
    summary: '{label}: {count} puntos, de {first} a {last}; mínimo {min}, máximo {max}.',
    trend: 'Tendencia',
    trendUp: 'al alza',
    trendDown: 'a la baja',
    trendFlat: 'estable',
    period: 'Período',
    value: 'Valor',
  },
  progress: {
    usedOfLimit: '{used} de {limit}',
    overLimit: 'Límite alcanzado',
  },
  nav: {
    main: 'Navegación principal',
    tabs: 'Navegación inferior',
    breadcrumbs: 'Ruta',
  },
  password: {
    show: 'Mostrar contraseña',
    hide: 'Ocultar contraseña',
  },
  money: {
    hint: 'Importe en {currency}',
  },
};
