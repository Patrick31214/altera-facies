/** The JSON payload the API sends in each Web Push message (see core deliverNotification). */
export interface PushPayload {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** The exact place in the app (law 13). */
  readonly link: string;
  readonly category: string;
  readonly tag: string;
  readonly badge: number;
  readonly urgent: boolean;
}

export function parsePushPayload(text: string | null | undefined): PushPayload | null {
  if (!text) return null;
  try {
    const p = JSON.parse(text) as Partial<PushPayload>;
    if (typeof p.title !== 'string' || typeof p.link !== 'string' || !p.link.startsWith('/')) return null;
    return { id: String(p.id ?? ''), title: p.title, body: String(p.body ?? ''), link: p.link, category: String(p.category ?? ''), tag: String(p.tag ?? p.id ?? ''), badge: Number(p.badge ?? 0), urgent: !!p.urgent };
  } catch {
    return null;
  }
}

/** The URL a notification opens: its link, marked so the page can mark it read. */
export function notificationUrl(p: Pick<PushPayload, 'id' | 'link'>, origin: string): string {
  const url = new URL(p.link, origin);
  if (url.origin !== origin) return new URL('/', origin).toString();
  if (p.id) url.searchParams.set('notificacao', p.id);
  return url.toString();
}
