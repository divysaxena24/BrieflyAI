import { z } from "zod";

export const ragPlatformSelectionSchema = z.enum([
  "all",
  "gmail",
  "calendar",
  "drive",
  "github",
  "discord",
  "telegram",
]);

export const chatMessageSchema = z.object({
  message: z.string().min(1),
  platform: ragPlatformSelectionSchema.optional(),
  mode: z.enum(["rag", "tool"]).optional(),
  history: z.array(z.string()).optional(),
  context: z.any().optional(),
});

export type ChatMessageInput = z.infer<typeof chatMessageSchema>;
export type RagPlatformSelectionInput = z.infer<typeof ragPlatformSelectionSchema>;
