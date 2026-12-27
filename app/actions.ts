"use server";

import { redirect } from "next/navigation";
import { auth, clerkClient } from "@clerk/nextjs/server";

/**
 * Revoke the active Clerk session on the server and redirect to home.
 * Client components should prefer `useClerk().signOut({ redirectUrl: "/" })`
 * so browser-side Clerk state is also cleared immediately.
 */
export async function signOut() {
  try {
    const { sessionId } = await auth();
    if (sessionId) {
      const client = await clerkClient();
      await client.sessions.revokeSession(sessionId);
    }
  } catch {
    // Non-critical – proceed with redirect
  }
  redirect("/");
}
