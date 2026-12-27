import { z } from "zod";
import { withHandler } from "@/lib/api/handler";
import { requireAppUserId } from "@/lib/api/auth";
import { getRagStats, syncAllConnectedPlatforms } from "@/lib/ai/rag";
import { validateSchema } from "@/lib/validators";
import { ragPlatformSelectionSchema } from "@/lib/validators/ai";

export const dynamic = "force-dynamic";

const syncBodySchema = z.object({
  platform: ragPlatformSelectionSchema.optional(),
});

/** GET /api/rag/sync — returns per-platform indexed RAG document counts. */
export const GET = withHandler(async () => {
  const userId = await requireAppUserId();
  const stats = await getRagStats(userId);
  return { message: "RAG index stats fetched", data: stats };
});

/** POST /api/rag/sync — ingests live data from connected platform(s) into Neon RAG store. */
export const POST = withHandler(async (request: Request) => {
  const userId = await requireAppUserId();
  const rawBody = await request.json().catch(() => ({}));
  const validated = validateSchema(syncBodySchema, rawBody ?? {});
  const platform = validated.platform ?? "all";

  const results = await syncAllConnectedPlatforms(userId, platform);
  const stats = await getRagStats(userId);

  return {
    message: platform === "all" ? "Synced connected platforms" : `Synced ${platform}`,
    data: { results, stats },
  };
});

