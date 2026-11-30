import { bigint, char, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';

export const aiConversations = pgTable('ai_conversations', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  clinicId: uuid('clinic_id'),
  userId: uuid('user_id').notNull(),
  purpose: text('purpose').notNull(),
  title: text('title'),
  model: text('model'),
  messageCount: integer('message_count').notNull().default(0),
  inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
  outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
  costCents: bigint('cost_cents', { mode: 'number' }).notNull().default(0),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  lastMessageAt: tstz('last_message_at'),
});

export const aiMessages = pgTable('ai_messages', {
  ...standardColumns(),
  conversationId: uuid('conversation_id').notNull(),
  organizationId: uuid('organization_id'),
  userId: uuid('user_id').notNull(),
  seq: integer('seq').notNull(),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  contentCiphertext: text('content_ciphertext').notNull(),
  inputMode: text('input_mode').$type<'text' | 'voice'>(),
  model: text('model'),
  stopReason: text('stop_reason'),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  costCents: bigint('cost_cents', { mode: 'number' }).notNull().default(0),
  currency: char('currency', { length: 3 }).notNull().default('BRL'),
  proposalIds: uuid('proposal_ids').array().notNull().default([]),
});
