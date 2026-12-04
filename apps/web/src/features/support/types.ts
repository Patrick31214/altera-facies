import type { paths } from '@af/sdk';

/** Response bodies of the support endpoints (generated from the OpenAPI document). */
type Get<P extends keyof paths> = paths[P] extends { get: { responses: { 200: { content: { 'application/json': infer R } } } } } ? R : never;

export type HelpArticleList = Get<'/help/articles'>;
export type HelpArticleSummary = HelpArticleList['items'][number];
export type HelpCategory = HelpArticleList['categories'][number];
export type HelpArticle = Get<'/help/articles/{slug}'>;
export type HelpTour = Get<'/help/tour'>;
export type ClinicTicketPage = Get<'/org/support/tickets'>;
export type ClinicTicketRow = ClinicTicketPage['items'][number];
export type ClinicTicket = Get<'/org/support/tickets/{ticketId}'>;
export type DeskList = Get<'/founder/support/tickets'>;
export type DeskRow = DeskList['items'][number];
export type DeskTicket = Get<'/founder/support/tickets/{ticketId}'>;
export type DeskOverview = Get<'/founder/support'>;
export type MacroList = Get<'/founder/support/macros'>;
export type Macro = MacroList['items'][number];
export type SupportSettings = Get<'/founder/support/settings'>;
export type KbList = Get<'/founder/help/articles'>;
export type KbArticle = KbList['items'][number];
export type KbArticleFull = Get<'/founder/help/articles/{articleId}'>;

export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export const PRIORITIES: readonly Priority[] = ['low', 'normal', 'high', 'urgent'];
export const DESK_VIEWS = ['open', 'mine', 'unassigned', 'breached', 'resolved', 'all'] as const;
export type DeskView = (typeof DESK_VIEWS)[number];
export const CHANNELS = ['app', 'whatsapp', 'chat', 'email', 'phone'] as const;
export type Channel = (typeof CHANNELS)[number];
