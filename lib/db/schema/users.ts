import { pgTable, uuid, text, timestamp, index } from "drizzle-orm/pg-core";

/**
 * Application-level users table.
 * Mirrors Clerk users (`auth_user_id` stores Clerk user IDs such as `user_...`)
 * with additional profile fields.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    authUserId: text("auth_user_id").notNull().unique(),
    email: text("email").notNull().unique(),
    fullName: text("full_name"),
    avatarUrl: text("avatar_url"),
    provider: text("provider"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_users_auth_user_id").on(table.authUserId),
    index("idx_users_email").on(table.email),
  ]
);
