import { NextResponse } from "next/server";
import { ensureAppUser, getAuthUserId } from "@/lib/auth";
import { getActivityLogs } from "@/lib/db/queries";
import { logger } from "@/lib/logger";
import { enforceRateLimit, RateLimitError } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  logger.debug("GET /api/activity - handler");

  try {
    const authUserId = await getAuthUserId();
    await enforceRateLimit(request, "general", authUserId);
    if (!authUserId) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const appUser = await ensureAppUser();
    if (!appUser) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const activities = await getActivityLogs({ userId: appUser.id, limit: 10 });

    // Map to the frontend-friendly shape
    const data = activities.map((a) => ({
      id: a.id,
      platformId: a.platform ?? "unknown",
      action: a.action,
      details: a.details,
      type: inferActivityType(a.action),
      createdAt: a.createdAt.toISOString(),
    }));

    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof RateLimitError) {
      return NextResponse.json(
        { message: err.message, code: err.code },
        { status: 429, headers: err.toHeaders() },
      );
    }
    logger.error("GET /api/activity failed", { error: String(err) });
    return NextResponse.json({ message: "Internal error" }, { status: 500 });
  }
}

/**
 * Map an activity action string to a timeline entry type for the UI.
 */
function inferActivityType(action: string): "connected" | "disconnected" | "synced" | "refreshed" | "error" | "configured" {
  const lower = action.toLowerCase();
  if (lower.includes("disconnect")) return "disconnected";
  if (lower.includes("connect")) return "connected";
  if (lower.includes("sync") || lower.includes("fetch")) return "synced";
  if (lower.includes("refresh")) return "refreshed";
  if (lower.includes("error") || lower.includes("fail")) return "error";
  return "configured";
}
