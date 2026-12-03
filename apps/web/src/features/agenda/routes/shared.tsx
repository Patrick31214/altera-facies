

/**
 * Server entry points of the agenda overlays, shared by the intercepted routes (opened from the
 * agenda or the Daily Briefing, the page stays underneath) and the full-page routes (direct link,
 * reload, a notification). Each loads exactly what it shows.
 */
export type Mode = 'intercepted' | 'page';

export type SearchParams = Record<string, string | string[] | undefined>;

export const PARENT = '/agenda';
