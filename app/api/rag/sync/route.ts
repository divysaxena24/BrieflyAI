import { z } from "zod";
import { withHandler } from "@/lib/api/handler";
import { requireAppUserId } from "@/lib/api/auth";
import { getRagStats, syncAllConnectedPlatforms } from "@/lib/ai/rag";
import { AppError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { validateSchema } from "@/lib/validators";
import { ragPlatformSelectionSchema } from "@/lib/validators/ai";

export const dynamic = "force-dynamic";

const syncBodySchema = z.object({
  platform: ragPlatformSelectionSchema.optional(),
});

/** GET /api/rag/sync - returns per-platform indexed RAG document counts. */
export const GET = withHandler(async (request: Request) => {
  const userId = await requireAppUserId();
  await enforceRateLimit(request, "rag", userId);
  const stats = await getRagStats(userId);
  return { message: "RAG index stats fetched", data: stats };
});

/** POST /api/rag/sync - ingests live data from connected platform(s) into Neon RAG store. */
export const POST = withHandler(async (request: Request) => {
  const userId = await requireAppUserId();
  await enforceRateLimit(request, "rag", userId);
  const rawBody = await request.json().catch(() => ({}));
  const validated = validateSchema(syncBodySchema, rawBody ?? {});
  const platform = validated.platform ?? "all";

  const results = await syncAllConnectedPlatforms(userId, platform);
  const stats = await getRagStats(userId);

  const synced = results.filter((r) => r.status === "synced");
  const errored = results.filter((r) => r.status === "error");

  if (synced.length === 0 && errored.length > 0) {
    const failedPlatforms = errored.map((r) => r.platform).join(", ");
    throw new AppError(
      `Failed to sync connected platform(s): ${failedPlatforms}.`,
      502,
      "rag_sync_failed",
      { results },
    );
  }

  return {
    message:
      errored.length > 0
        ? `Partially synced (${synced.length} succeeded, ${errored.length} failed)`
        : platform === "all"
          ? "Synced connected platforms"
          : `Synced ${platform}`,
    data: { results, stats },
  };
});

