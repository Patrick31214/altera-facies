import type { paths } from '@af/sdk';

/** Shapes of the messaging API (generated from the action registry's OpenAPI). */
type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } }
  ? Json<R>
  : T extends { responses: { 201: infer R } }
    ? Json<R>
    : never;

export type ConversationList = Ok<paths['/messaging/conversations']['get']>;
export type ConversationItem = ConversationList['items'][number];
export type ConversationDetail = Ok<paths['/messaging/conversations/{conversationId}']['get']>;
export type MessageItem = Ok<
  paths['/messaging/conversations/{conversationId}/messages']['get']
>['items'][number];
export type Suggestion = NonNullable<
  Ok<paths['/messaging/conversations/{conversationId}/suggestion']['get']>['suggestion']
>;
export type Counts = Ok<paths['/messaging/inbox/counts']['get']>;
export type QuickReply = Ok<paths['/messaging/quick-replies']['get']>['items'][number];
export type Template = Ok<paths['/messaging/templates']['get']>['items'][number];
export type Settings = Ok<paths['/messaging/settings']['get']>;
export type Channel = Ok<paths['/messaging/channel']['get']>;
export type Person = Ok<paths['/messaging/assignees']['get']>['items'][number];

export const INBOX_FILTERS = [
  'all',
  'new',
  'care',
  'alerts',
  'unassigned',
  'mine',
  'waiting',
  'ai_handled',
] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];
export const SETTINGS_SECTIONS = [
  'canal',
  'atendimento',
  'horarios',
  'automacoes',
  'modelos',
  'respostas',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const parseFilter = (v: string | null | undefined): InboxFilter =>
  (INBOX_FILTERS as readonly string[]).includes(v ?? '') ? (v as InboxFilter) : 'all';

/** The name shown for a conversation: the patient, the WhatsApp profile, or the masked number. */
export const displayName = (c: Pick<ConversationItem, 'patient' | 'contact'>) =>
  c.patient?.name ?? c.contact.name ?? c.contact.phoneHint ?? '—';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
