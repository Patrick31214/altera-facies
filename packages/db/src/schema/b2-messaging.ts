// Build 2 · WhatsApp (Cloud API) and the Secretary AI inbox: Drizzle tables (mirror of migration 0250).
import { bigint, boolean, char, integer, jsonb, pgTable, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

export type WhatsAppMode = 'platform' | 'own';
export type WhatsAppAccountStatus = 'pending' | 'connected' | 'disconnected' | 'error';
export type TemplateCategory = 'marketing' | 'utility' | 'authentication';
export type TemplateStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled';
export type ConversationChannel = 'whatsapp_own' | 'whatsapp_platform' | 'portal';
export type MessageDirection = 'inbound' | 'outbound' | 'internal';
export type MessageKind =
  'text' | 'media' | 'template' | 'interactive' | 'reaction' | 'location' | 'note' | 'system' | 'unsupported';
export type MessageAuthor = 'contact' | 'user' | 'auto_rule' | 'care_ai' | 'system';
export type MessageChannel = 'whatsapp' | 'email' | 'portal' | 'internal';
export type MessageStatus =
  'received' | 'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'cancelled';
export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';
export type AssignmentMode = 'manual' | 'round_robin' | 'default_user';

export interface CandidateNumber {
  readonly id: string;
  readonly display: string;
  readonly name: string | null;
}

export interface FaqEntry {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly keywords: string[];
  readonly autoAnswer: boolean;
}

/** {"mon": [["08:00","18:00"]], …} in the clinic's time zone. */
export type OpeningHours = Partial<
  Record<'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun', [string, string][]>
>;

export const whatsappAccounts = pgTable('whatsapp_accounts', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  mode: text('mode').$type<WhatsAppMode>().notNull(),
  status: text('status').$type<WhatsAppAccountStatus>().notNull().default('pending'),
  routingCode: text('routing_code'),
  wabaId: text('waba_id'),
  businessId: text('business_id'),
  phoneNumberId: text('phone_number_id'),
  displayPhoneNumber: text('display_phone_number'),
  verifiedName: text('verified_name'),
  qualityRating: text('quality_rating'),
  messagingLimit: text('messaging_limit'),
  accessTokenCiphertext: text('access_token_ciphertext'),
  tokenExpiresAt: tstz('token_expires_at'),
  registrationPinCiphertext: text('registration_pin_ciphertext'),
  candidateNumbers: jsonb('candidate_numbers').$type<CandidateNumber[]>().notNull().default([]),
  registeredAt: tstz('registered_at'),
  subscribedAt: tstz('subscribed_at'),
  connectedBy: uuid('connected_by'),
  connectedAt: tstz('connected_at'),
  disconnectedAt: tstz('disconnected_at'),
  lastError: text('last_error'),
  lastSyncedAt: tstz('last_synced_at'),
});

export const whatsappTemplates = pgTable('whatsapp_templates', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  whatsappAccountId: uuid('whatsapp_account_id'),
  key: text('key').notNull(),
  name: text('name').notNull(),
  language: text('language').notNull(),
  category: text('category').$type<TemplateCategory>().notNull(),
  bodyText: text('body_text').notNull(),
  headerText: text('header_text'),
  footerText: text('footer_text'),
  buttons: jsonb('buttons')
    .$type<{ type: 'QUICK_REPLY' | 'URL'; text: string; url?: string }[]>()
    .notNull()
    .default([]),
  paramCount: integer('param_count').notNull().default(0),
  status: text('status').$type<TemplateStatus>().notNull().default('draft'),
  metaTemplateId: text('meta_template_id'),
  rejectionReason: text('rejection_reason'),
  quality: text('quality'),
  submittedAt: tstz('submitted_at'),
  approvedAt: tstz('approved_at'),
  lastSyncedAt: tstz('last_synced_at'),
});

export const messagingSettings = pgTable('messaging_settings', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  assignmentMode: text('assignment_mode').$type<AssignmentMode>().notNull().default('manual'),
  defaultAssigneeId: uuid('default_assignee_id'),
  slaFirstResponseMinutes: integer('sla_first_response_minutes').notNull().default(15),
  slaEscalationMinutes: integer('sla_escalation_minutes').notNull().default(30),
  escalationUserIds: uuid('escalation_user_ids').array().notNull().default([]),
  openingHours: jsonb('opening_hours').$type<OpeningHours>().notNull().default({}),
  autoDraft: boolean('auto_draft').notNull().default(false),
  outsideHoursAckEnabled: boolean('outside_hours_ack_enabled').notNull().default(false),
  outsideHoursAckText: text('outside_hours_ack_text'),
  faqs: jsonb('faqs').$type<FaqEntry[]>().notNull().default([]),
  emergencyPhone: text('emergency_phone'),
  addressText: text('address_text'),
  emailFallback: boolean('email_fallback').notNull().default(true),
  portalFallback: boolean('portal_fallback').notNull().default(true),
});

export const quickReplies = pgTable('quick_replies', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  title: text('title').notNull(),
  body: text('body').notNull(),
  icon: text('icon'),
  position: integer('position').notNull().default(0),
});

export const messagingContacts = pgTable('messaging_contacts', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  patientId: uuid('patient_id'),
  phoneCiphertext: text('phone_ciphertext'),
  phoneBidx: bytea('phone_bidx'),
  phoneHint: text('phone_hint'),
  profileNameCiphertext: text('profile_name_ciphertext'),
  optedOutAt: tstz('opted_out_at'),
  optOutSource: text('opt_out_source'),
  lastInboundAt: tstz('last_inbound_at'),
});

export const conversations = pgTable('conversations', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  contactId: uuid('contact_id').notNull(),
  patientId: uuid('patient_id'),
  channel: text('channel').$type<ConversationChannel>().notNull(),
  status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
  assignedTo: uuid('assigned_to'),
  assignedAt: tstz('assigned_at'),
  assignedBy: uuid('assigned_by'),
  firstContact: boolean('first_contact').notNull().default(false),
  lastMessageAt: tstz('last_message_at'),
  lastInboundAt: tstz('last_inbound_at'),
  lastOutboundAt: tstz('last_outbound_at'),
  lastDirection: text('last_direction').$type<MessageDirection>(),
  lastPreviewCiphertext: text('last_preview_ciphertext'),
  unreadCount: integer('unread_count').notNull().default(0),
  awaitingSince: tstz('awaiting_since'),
  slaDueAt: tstz('sla_due_at'),
  escalationLevel: smallint('escalation_level').notNull().default(0),
  lastEscalatedAt: tstz('last_escalated_at'),
  aiHandled: boolean('ai_handled').notNull().default(false),
  suggestionReady: boolean('suggestion_ready').notNull().default(false),
  carePlanId: uuid('care_plan_id'),
  alert: boolean('alert').notNull().default(false),
  closedAt: tstz('closed_at'),
  closedBy: uuid('closed_by'),
});

export const messages = pgTable('messages', {
  ...standardColumns(),
  conversationId: uuid('conversation_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  direction: text('direction').$type<MessageDirection>().notNull(),
  kind: text('kind').$type<MessageKind>().notNull(),
  authorType: text('author_type').$type<MessageAuthor>().notNull(),
  authorUserId: uuid('author_user_id'),
  channel: text('channel').$type<MessageChannel>().notNull(),
  bodyCiphertext: text('body_ciphertext'),
  systemCode: text('system_code'),
  systemParams: jsonb('system_params').$type<Record<string, string | number | null>>().notNull().default({}),
  mediaObjectId: uuid('media_object_id'),
  mediaKind: text('media_kind').$type<MediaKind>(),
  mediaStatus: text('media_status').$type<'pending' | 'available' | 'rejected' | 'failed'>(),
  providerMediaId: text('provider_media_id'),
  templateId: uuid('template_id'),
  templateParamsCiphertext: text('template_params_ciphertext'),
  providerMessageId: text('provider_message_id'),
  replyToMessageId: uuid('reply_to_message_id'),
  purpose: text('purpose'),
  sourceType: text('source_type'),
  sourceId: uuid('source_id'),
  status: text('status').$type<MessageStatus>().notNull(),
  errorCode: text('error_code'),
  errorDetail: text('error_detail'),
  attempts: integer('attempts').notNull().default(0),
  meterKey: text('meter_key'),
  meteredAt: tstz('metered_at'),
  autoRule: text('auto_rule'),
  sentAt: tstz('sent_at'),
  deliveredAt: tstz('delivered_at'),
  readAt: tstz('read_at'),
  failedAt: tstz('failed_at'),
});

export const whatsappUnroutedMessages = pgTable('whatsapp_unrouted_messages', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  phoneCiphertext: text('phone_ciphertext').notNull(),
  phoneBidx: bytea('phone_bidx').notNull(),
  phoneHint: text('phone_hint'),
  profileNameCiphertext: text('profile_name_ciphertext'),
  payloadCiphertext: text('payload_ciphertext').notNull(),
  providerMessageId: text('provider_message_id').notNull(),
  receivedAt: tstz('received_at').notNull(),
  routedClinicId: uuid('routed_clinic_id'),
  routedBy: uuid('routed_by'),
  routedAt: tstz('routed_at'),
  routedMessageId: uuid('routed_message_id'),
  supportTicketId: uuid('support_ticket_id'),
});

export const messagingSuggestions = pgTable('messaging_suggestions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  conversationId: uuid('conversation_id').notNull(),
  forMessageId: uuid('for_message_id'),
  status: text('status').$type<'ready' | 'sent' | 'dismissed' | 'superseded'>().notNull().default('ready'),
  draftCiphertext: text('draft_ciphertext'),
  proposalsCiphertext: text('proposals_ciphertext'),
  intent: text('intent'),
  requestedBy: uuid('requested_by'),
  model: text('model'),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  costCents: bigint('cost_cents', { mode: 'number' }).notNull().default(0),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  decidedBy: uuid('decided_by'),
  decidedAt: tstz('decided_at'),
  sentMessageId: uuid('sent_message_id'),
});

export const whatsappWebhookEvents = pgTable('whatsapp_webhook_events', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  bodySha256: char('body_sha256', { length: 64 }).notNull(),
  payloadCiphertext: text('payload_ciphertext').notNull(),
  status: text('status').$type<'pending' | 'processed' | 'failed'>().notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  receivedAt: tstz('received_at').notNull().defaultNow(),
  processedAt: tstz('processed_at'),
  lastError: text('last_error'),
});
