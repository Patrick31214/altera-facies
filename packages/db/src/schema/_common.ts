import { customType, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** bytea mapped to Node Buffers (blind indexes, hashes, wrapped keys). */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/** inet, exchanged as text. */
export const inet = customType<{ data: string; driverData: string }>({
  dataType: () => 'inet',
});

export const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** id + created/updated metadata + soft delete: present on every mutable table. */
export const standardColumns = () => ({
  id: uuid('id').primaryKey(),
  createdAt: tstz('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  deletedAt: tstz('deleted_at'),
  deletedBy: uuid('deleted_by'),
  deletionReason: text('deletion_reason'),
});

export type ScopeType = 'platform' | 'organization' | 'clinic' | 'own';
export type Locale = 'pt-BR' | 'en' | 'es';
