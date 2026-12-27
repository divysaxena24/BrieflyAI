/**
 * Engine API authentication.
 *
 * Centralizes Clerk session verification and resolves (or provisions) the
 * corresponding application user id used as the persistence scope.
 */

import { ensureAppUser, getAuthUserId } from "@/lib/auth";
import { AuthenticationError, AuthorizationError } from "@/lib/errors";

/**
 * Resolve the authenticated application user id.
 *
 * Throws `AuthenticationError` (401) without a session and
 * `AuthorizationError` (403) when the authenticated account has no app
 * profile. The returned id doubles as the persistence scope.
 */
export async function requireAppUserId(): Promise<string> {
  const authUserId = await getAuthUserId();
  if (!authUserId) {
    throw new AuthenticationError();
  }
  const appUser = await ensureAppUser();
  if (!appUser) {
    throw new AuthorizationError("Authenticated user has no app profile");
  }
  return appUser.id;
}
