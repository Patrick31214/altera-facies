

/**
 * Server entry points of the team overlays, shared by the intercepted routes (opened from the
 * list) and the full-page routes (direct link or reload). Each loads exactly what it shows.
 */
export type Mode = 'intercepted' | 'page';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
