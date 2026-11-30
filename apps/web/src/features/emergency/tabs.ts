/** The management page's tabs (kept in the URL, law 11). Shared by the server route and the client view. */
export const MANAGE_TABS = ['protocolos', 'contatos', 'escala', 'intercorrencias'] as const;
export type ManageTab = (typeof MANAGE_TABS)[number];
