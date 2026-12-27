import { logger } from "@/lib/logger";
import { handleAIRequest, type AIOrchestratorResult } from "@/lib/ai";
import { answerWithRAG, type RagPlatformSelection } from "@/lib/ai/rag";

export interface GenerateSummaryOptions {
  userId?: string;
  platform?: RagPlatformSelection;
  mode?: "rag" | "tool";
  history?: readonly string[];
}

/**
 * AI service — the seam the `/api/ai` route calls.
 *
 * Defaults to the RAG pipeline (retrieves indexed documents from all 6
 * connected platforms or the user's selected platform in Neon Postgres).
 * Falls back to the single-step tool orchestrator when `mode === "tool"` or
 * no `userId` is provided.
 */
export async function generateSummary(
  message: string,
  options: GenerateSummaryOptions = {},
): Promise<AIOrchestratorResult> {
  logger.debug("AI: generateSummary called", {
    mode: options.mode ?? "rag",
    platform: options.platform ?? "all",
    hasUserId: Boolean(options.userId),
  });

  if ((options.mode ?? "rag") === "rag" && options.userId) {
    return answerWithRAG({
      userId: options.userId,
      query: message,
      platform: options.platform ?? "all",
      history: options.history,
    });
  }

  return handleAIRequest({ query: message, history: options.history });
}

export const aiService = { generateSummary };

export default aiService;
