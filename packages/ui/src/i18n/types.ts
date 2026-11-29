/** Every built-in string of @af/ui. Templates use `{name}` placeholders filled by `formatMessage`. */
export interface UiMessages {
  common: {
    close: string;
    loading: string;
    comingSoon: string;
    comingSoonDescription: string;
    saved: string;
    noResults: string;
    noResultsDescription: string;
    required: string;
    optional: string;
    clear: string;
    moreActions: string;
    skipToContent: string;
    openMenu: string;
    closeMenu: string;
  };
  table: {
    loadMore: string;
    loadingMore: string;
    loadingRows: string;
    /** Announced after a page is appended. Placeholder: {count}. */
    rowsLoaded: string;
    openRow: string;
  };
  toast: {
    region: string;
    close: string;
    errorDefault: string;
  };
  simulation: {
    watermark: string;
  };
  estimated: {
    label: string;
    description: string;
  };
  chat: {
    /** Label of an automatic AI message. Placeholder: {agent}. */
    aiLabel: string;
    aiLabelGeneric: string;
    quickReplies: string;
    sent: string;
    delivered: string;
    read: string;
  };
  date: {
    choose: string;
    openCalendar: string;
    previousMonth: string;
    nextMonth: string;
    previousYear: string;
    nextYear: string;
    today: string;
    /** Placeholder of the typed date in the locale order. */
    placeholder: string;
    invalid: string;
    outOfRange: string;
    calendar: string;
  };
  select: {
    placeholder: string;
  };
  search: {
    placeholder: string;
    clear: string;
  };
  copilot: {
    placeholder: string;
    open: string;
    voice: string;
  };
  layer: {
    /** Placeholder: {layer}. */
    opacity: string;
    /** Placeholder: {layer}. */
    visibility: string;
  };
  chart: {
    /** Placeholders: {label}, {first}, {last}, {min}, {max}, {count}. */
    summary: string;
    trend: string;
    trendUp: string;
    trendDown: string;
    trendFlat: string;
    period: string;
    value: string;
  };
  progress: {
    /** Placeholders: {used}, {limit}. */
    usedOfLimit: string;
    overLimit: string;
  };
  nav: {
    main: string;
    tabs: string;
    breadcrumbs: string;
  };
  password: {
    show: string;
    hide: string;
  };
  money: {
    /** Placeholder: {currency}. */
    hint: string;
  };
}

export type UiLocale = 'pt-BR' | 'en' | 'es';

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };
