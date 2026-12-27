import { pgTable, uuid, text, jsonb, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./users";

/**
 * Indexed RAG document chunks ingested from connected integration platforms.
 *
 * Scoped per application `user_id` and `platform` so the AI assistant can
 * answer questions across all 6 connected platforms or filtered to a single
 * platform selected by the user.
 */
export const ragDocuments = pgTable(
  "rag_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** One of: gmail | calendar | drive | github | discord | telegram */
    platform: text("platform").notNull(),
    /** Source entity kind: email | event | file | repo | issue | guild | message */
    sourceType: text("source_type").notNull(),
    /** Stable provider-side identifier (unique per user + platform). */
    externalId: text("external_id").notNull(),
    title: text("title").notNull(),
    /** Normalized searchable text content sent as grounded RAG context. */
    content: text("content").notNull(),
    url: text("url"),
    metadata: jsonb("metadata").default({}),
    /** Provider-side item timestamp (used for recency boosting). */
    sourceTimestamp: timestamp("source_timestamp", { withTimezone: true }),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("uq_rag_documents_user_platform_external").on(
      table.userId,
      table.platform,
      table.externalId
    ),
    index("idx_rag_documents_user_platform").on(table.userId, table.platform),
    index("idx_rag_documents_synced_at").on(table.syncedAt),
  ]
);

export type RagDocumentRow = typeof ragDocuments.$inferSelect;
export type NewRagDocumentRow = typeof ragDocuments.$inferInsert;

