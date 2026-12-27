import { eq } from "drizzle-orm";
import { db, users } from "@/lib/db";

/**
 * Find a user by their Clerk auth_user_id (e.g. "user_...").
 */
export async function findUserByAuthId(authUserId: string) {
  const result = await db
    .select()
    .from(users)
    .where(eq(users.authUserId, authUserId))
    .limit(1);
  return result[0] ?? null;
}

/**
 * Find a user by their internal UUID.
 */
export async function findUserById(id: string) {
  const result = await db
    .select()
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return result[0] ?? null;
}

/**
 * Find a user by their email address.
 */
export async function findUserByEmail(email: string) {
  const result = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  return result[0] ?? null;
}

/**
 * Type for creating a new user.
 */
export interface CreateUserInput {
  authUserId: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  provider?: string;
}

/**
 * Create a new user record, or return the existing one.
 * If a record already exists with the same email (e.g. migrated from Supabase Auth),
 * link it to the new Clerk `authUserId` so integrations and preferences stay intact.
 */
export async function createUser(input: CreateUserInput) {
  const existing = await findUserByAuthId(input.authUserId);
  if (existing) return existing;

  if (input.email) {
    const byEmail = await findUserByEmail(input.email);
    if (byEmail) {
      const updated = await db
        .update(users)
        .set({
          authUserId: input.authUserId,
          fullName: input.fullName ?? byEmail.fullName,
          avatarUrl: input.avatarUrl ?? byEmail.avatarUrl,
          provider: input.provider ?? byEmail.provider ?? "clerk",
          updatedAt: new Date(),
        })
        .where(eq(users.id, byEmail.id))
        .returning();
      return updated[0] ?? byEmail;
    }
  }

  const result = await db
    .insert(users)
    .values({
      authUserId: input.authUserId,
      email: input.email,
      fullName: input.fullName,
      avatarUrl: input.avatarUrl,
      provider: input.provider ?? "clerk",
    })
    .returning();

  return result[0];
}

/**
 * Update a user's profile fields.
 */
export async function updateUser(
  id: string,
  data: Partial<{
    fullName: string | null;
    avatarUrl: string | null;
    email: string;
  }>
) {
  const result = await db
    .update(users)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(users.id, id))
    .returning();
  return result[0] ?? null;
}
