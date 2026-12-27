import { withHandler } from "@/lib/api/handler";
import { aiService } from "@/lib/services/ai";
import { ensureAppUser, getAuthUserId } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { validateSchema } from "@/lib/validators";
import { chatMessageSchema } from "@/lib/validators/ai";
import { AppError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export const POST = withHandler(async (request: Request) => {
  logger.debug("POST /api/ai - handler");
  let body: any;
  try {
    body = await request.json();
  } catch (err) {
    logger.warn("Invalid JSON in request body", { error: (err as Error)?.message });
    throw new AppError("Request body is missing or contains invalid JSON.", 400, "invalid_json");
  }

  if (body == null || (typeof body === "object" && Object.keys(body).length === 0)) {
    logger.warn("Empty request body", { body });
    throw new AppError("Request body is missing or contains invalid JSON.", 400, "invalid_json");
  }
  const validated = validateSchema(chatMessageSchema, body);
  const mode = validated.mode ?? "rag";
  const platform = validated.platform ?? "all";

  let userId: string | undefined;
  const authUserId = await getAuthUserId();
  await enforceRateLimit(request, "ai", authUserId);

  if (mode === "rag") {
    const appUser = await ensureAppUser();
    if (!appUser) {
      throw new AppError("Unauthorized", 401, "authentication_required");
    }
    userId = appUser.id;
  }

  logger.info("AI request validated", {
    len: String((validated.message || "").length),
    mode,
    platform,
  });

  const res = await aiService.generateSummary(validated.message, {
    userId,
    platform,
    mode,
    history: validated.history,
  });
  return { message: "Summary generated", data: res };
});
