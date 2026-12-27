import { redirect } from "next/navigation";
import { auth, currentUser } from "@clerk/nextjs/server";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AuthUser = {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
};

// ---------------------------------------------------------------------------
// Server-side helpers
// ---------------------------------------------------------------------------

/**
 * Fast session check returning the Clerk `userId` (`user_...`) or `null`.
 */
export async function getAuthUserId(): Promise<string | null> {
  try {
    const { userId } = await auth();
    return userId ?? null;
  } catch {
    return null;
  }
}

/**
 * Retrieve the currently authenticated user from Clerk.
 * Returns `null` when not authenticated.
 *
 * Use in Server Components, Server Actions, and Route Handlers.
 */
export async function getCurrentUser(): Promise<AuthUser | null> {
  try {
    const user = await currentUser();
    if (!user) return null;

    const email =
      user.primaryEmailAddress?.emailAddress ??
      user.emailAddresses[0]?.emailAddress ??
      "";
    const fullName =
      user.fullName ??
      ([user.firstName, user.lastName].filter(Boolean).join(" ") ||
        email.split("@")[0] ||
        null);

    return {
      id: user.id,
      email,
      fullName,
      avatarUrl: user.imageUrl ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Retrieve the currently authenticated user or redirect to sign-in.
 *
 * Use in Server Components that require authentication.
 */
export async function requireUser(): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  // Ensure an application-level user row exists in Postgres.
  await saveUserToDatabase({
    authUserId: user.id,
    fullName: user.fullName ?? user.email.split("@")[0] ?? "User",
    email: user.email,
    avatarUrl: user.avatarUrl,
    provider: "clerk",
  });
  return user;
}

/**
 * Resolve the authenticated Clerk user to their application `users` row,
 * creating (or email-linking) the row automatically if it does not exist yet.
 * Returns `null` when not authenticated.
 */
export async function ensureAppUser() {
  const authUserId = await getAuthUserId();
  if (!authUserId) return null;

  const { findUserByAuthId, createUser } = await import("@/lib/db/queries");
  const existing = await findUserByAuthId(authUserId);
  if (existing) return existing;

  const user = await getCurrentUser();
  if (!user) return null;

  return createUser({
    authUserId: user.id,
    email: user.email,
    fullName: user.fullName ?? user.email.split("@")[0] ?? "User",
    avatarUrl: user.avatarUrl,
    provider: "clerk",
  });
}

// ---------------------------------------------------------------------------
// Database helpers
// ---------------------------------------------------------------------------

/**
 * Save a user to the custom `users` table after their first successful login.
 * Uses Drizzle ORM via the query layer.
 * No-op if a record with the same `auth_user_id` already exists; links by email
 * if a matching legacy row exists.
 */
export async function saveUserToDatabase(user: {
  authUserId: string;
  fullName: string;
  email: string;
  avatarUrl: string | null;
  /** Auth provider that created this user. Defaults to "clerk". */
  provider?: string;
}): Promise<void> {
  try {
    const { createUser } = await import("@/lib/db/queries");
    await createUser({
      authUserId: user.authUserId,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      provider: user.provider ?? "clerk",
    });
  } catch {
    // Non-critical – the Clerk session is already established
  }
}
