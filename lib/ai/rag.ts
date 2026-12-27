/**
 * BrieflyAI RAG (Retrieval-Augmented Generation) engine.
 *
 * Ingests live data from all 6 connected integration platforms into the Neon
 * Postgres `rag_documents` table per user, retrieves the most relevant chunks
 * for a query (across all platforms or scoped to a single selected platform),
 * and generates a grounded answer via Groq without fabricating data.
 */

import { and, desc, eq, sql } from "drizzle-orm";
import { db, ragDocuments, type RagDocumentRow } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { productionGroqClient, type GroqClient } from "./groq";
import { sanitizeForLLM } from "./sanitize";
import type { AIOrchestratorResult } from "./orchestrator";
import type { AIToolSource } from "./tools";
import GmailService from "@/lib/services/gmail/gmailService";
import CalendarService from "@/lib/services/calendar/calendarService";
import DriveService from "@/lib/services/drive/driveService";
import GitHubService from "@/lib/services/github/githubService";
import DiscordService, {
  DISCORD_BOT_REQUIRED_MESSAGE,
  DISCORD_BOT_REQUIRED_TITLE,
} from "@/lib/services/discord/discordService";
import TelegramService from "@/lib/services/telegram/telegramService";

export const RAG_PLATFORMS = [
  "gmail",
  "calendar",
  "drive",
  "github",
  "discord",
  "telegram",
] as const;

export type RagPlatform = (typeof RAG_PLATFORMS)[number];
export type RagPlatformSelection = RagPlatform | "all";

const MAX_CONTENT_LEN = 2000;
const DEFAULT_RETRIEVE_LIMIT = 14;
const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "have", "what",
  "when", "where", "which", "who", "whom", "whose", "how", "why", "are", "was",
  "were", "been", "being", "will", "would", "could", "should", "can", "may",
  "might", "about", "into", "over", "after", "before", "all", "any", "some",
  "our", "their", "his", "her", "its", "you", "me", "my", "show", "give", "tell",
  "find", "get", "list", "please", "summarize", "summary", "latest", "recent",
]);

export interface RagDocumentInput {
  platform: RagPlatform;
  sourceType: "email" | "event" | "file" | "repo" | "issue" | "guild" | "message";
  externalId: string;
  title: string;
  content: string;
  url?: string | null;
  metadata?: Record<string, unknown>;
  sourceTimestamp?: Date | null;
}

export interface PlatformSyncResult {
  platform: RagPlatform;
  status: "synced" | "skipped" | "error";
  count: number;
  note?: string;
  error?: string;
}

export interface RagStats {
  totalDocuments: number;
  platforms: Record<RagPlatform, { count: number; lastSyncedAt: string | null }>;
}

function truncate(text: string | null | undefined, max = MAX_CONTENT_LEN): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isNotConnectedError(err: unknown): boolean {
  if (!(err instanceof AppError)) return false;
  return [
    "google_not_connected",
    "github_not_connected",
    "discord_not_connected",
    "telegram_not_connected",
    "authentication_required",
    "reconnect_required",
    "missing_refresh_token",
    "token_not_found",
    "user_not_found",
  ].includes(err.code ?? "");
}

// ──────────────────────────────────────────────
//  Platform fetchers (live integration services)
// ──────────────────────────────────────────────

async function fetchGmailDocs(): Promise<RagDocumentInput[]> {
  const res = await GmailService.listMessages({ maxResults: 30 });
  return res.messages.map((m) => ({
    platform: "gmail",
    sourceType: "email",
    externalId: `gmail:${m.id}`,
    title: truncate(m.subject || "(No subject)", 240),
    content: truncate(
      `From: ${m.from ?? "Unknown"}\nTo: ${m.to ?? "Me"}\nDate: ${m.date ?? ""}\nSubject: ${m.subject ?? ""}\nLabels: ${(m.labelIds ?? []).join(", ")}\nSnippet: ${m.snippet ?? ""}`,
    ),
    url: `https://mail.google.com/mail/u/0/#inbox/${m.threadId ?? m.id}`,
    metadata: { from: m.from, threadId: m.threadId, labelIds: m.labelIds ?? [] },
    sourceTimestamp: toDate(m.date),
  }));
}

async function fetchCalendarDocs(): Promise<RagDocumentInput[]> {
  const from = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const to = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const res = await CalendarService.listEvents({ from, to, maxResults: 30 });
  return res.events.map((e) => {
    const attendees = (e.attendees ?? [])
      .map((a) => a.displayName || a.email || "")
      .filter(Boolean)
      .join(", ");
    return {
      platform: "calendar",
      sourceType: "event",
      externalId: `calendar:${e.id}`,
      title: truncate(e.summary || "(Untitled event)", 240),
      content: truncate(
        `Event: ${e.summary ?? "Untitled"}\nStart: ${e.start ?? ""}\nEnd: ${e.end ?? ""}\nLocation: ${e.location ?? ""}\nOrganizer: ${e.organizer?.displayName ?? e.organizer?.email ?? ""}\nAttendees: ${attendees}\nDescription: ${e.description ?? ""}`,
      ),
      url: null,
      metadata: { start: e.start, end: e.end, location: e.location, status: e.status },
      sourceTimestamp: toDate(e.start),
    };
  });
}

async function fetchDriveDocs(): Promise<RagDocumentInput[]> {
  const res = await DriveService.listFiles({ pageSize: 30 });
  return res.files.map((f) => ({
    platform: "drive",
    sourceType: "file",
    externalId: `drive:${f.id}`,
    title: truncate(f.name || "Untitled file", 240),
    content: truncate(
      `File: ${f.name}\nType: ${f.mimeType}\nSize: ${f.size ?? "unknown"} bytes\nModified: ${f.modifiedTime ?? ""}\nCreated: ${f.createdTime ?? ""}\nNote: Metadata only (drive.metadata.readonly scope).`,
    ),
    url: f.webViewLink ?? null,
    metadata: { mimeType: f.mimeType, size: f.size },
    sourceTimestamp: toDate(f.modifiedTime ?? f.createdTime),
  }));
}

async function fetchGitHubDocs(): Promise<RagDocumentInput[]> {
  const reposRes = await GitHubService.listRepositories({ perPage: 15, sort: "updated" });
  const docs: RagDocumentInput[] = [];

  for (const r of reposRes.repositories) {
    docs.push({
      platform: "github",
      sourceType: "repo",
      externalId: `github:repo:${r.id}`,
      title: truncate(r.fullName, 240),
      content: truncate(
        `Repository: ${r.fullName}\nDescription: ${r.description ?? "No description"}\nLanguage: ${r.language ?? "Unknown"}\nStars: ${r.starCount} | Open Issues: ${r.openIssuesCount} | Default Branch: ${r.defaultBranch ?? "main"}\nPrivate: ${r.isPrivate ? "yes" : "no"} | Updated: ${r.updatedAt ?? ""}`,
      ),
      url: r.htmlUrl,
      metadata: { fullName: r.fullName, language: r.language, openIssuesCount: r.openIssuesCount },
      sourceTimestamp: toDate(r.updatedAt),
    });
  }

  // Pull open issues from up to 5 most recently updated non-fork repos
  const topRepos = reposRes.repositories.filter((r) => !r.isFork).slice(0, 5);
  await Promise.allSettled(
    topRepos.map(async (r) => {
      const [owner, repo] = r.fullName.split("/");
      if (!owner || !repo) return;
      const issuesRes = await GitHubService.listIssues(owner, repo, { state: "open", perPage: 10 });
      for (const issue of issuesRes.issues ?? []) {
        docs.push({
          platform: "github",
          sourceType: "issue",
          externalId: `github:issue:${r.fullName}#${issue.number}`,
          title: truncate(`[${r.fullName}] #${issue.number}: ${issue.title}`, 240),
          content: truncate(
            `Repository: ${r.fullName}\nIssue #${issue.number}: ${issue.title}\nState: ${issue.state}\nAuthor: ${issue.user ?? "Unknown"}\nLabels: ${(issue.labels ?? []).join(", ")}\nComments: ${issue.comments ?? 0}\nUpdated: ${issue.updatedAt ?? ""}`,
          ),
          url: issue.htmlUrl,
          metadata: { repo: r.fullName, number: issue.number, labels: issue.labels ?? [] },
          sourceTimestamp: toDate(issue.updatedAt),
        });
      }
    }),
  );

  return docs;
}

async function fetchDiscordDocs(): Promise<RagDocumentInput[]> {
  const res = await DiscordService.listGuilds();
  return res.guilds.map((g) => ({
    platform: "discord",
    sourceType: "guild",
    externalId: `discord:guild:${g.id}`,
    title: truncate(g.name, 240),
    content: truncate(
      `Discord Server: ${g.name}\nOwner: ${g.owner ? "yes" : "no"}\nMembers: ${g.memberCount ?? "unknown"}\nJoined: ${g.joinedAt ?? "unknown"}\nFeatures: ${(g.features ?? []).join(", ")}\nNote: Reading channel messages requires a Discord Bot.`,
    ),
    url: null,
    metadata: { guildId: g.id, owner: g.owner, memberCount: g.memberCount },
    sourceTimestamp: toDate(g.joinedAt),
  }));
}

async function fetchTelegramDocs(): Promise<RagDocumentInput[]> {
  const chatsRes = await TelegramService.listChats();
  const docs: RagDocumentInput[] = [];

  for (const chat of chatsRes.chats.slice(0, 10)) {
    try {
      const msgRes = await TelegramService.listMessages(String(chat.id), 15);
      for (const msg of msgRes.messages ?? []) {
        const label = chat.title || chat.username || `Chat ${chat.id}`;
        const sender = msg.senderName ?? "Unknown";
        docs.push({
          platform: "telegram",
          sourceType: "message",
          externalId: `telegram:${chat.id}:${msg.id}`,
          title: truncate(`${label} — ${sender}`, 240),
          content: truncate(
            `Chat: ${label} (${chat.type ?? "chat"})\nFrom: ${sender}\nDate: ${msg.date ?? ""}\nText: ${msg.text || "[media/non-text message]"}`,
          ),
          url: null,
          metadata: { chatId: chat.id, chatTitle: label, messageId: msg.id },
          sourceTimestamp: toDate(msg.date),
        });
      }
    } catch (err) {
      logger.debug("RAG Telegram chat fetch skipped", { chatId: chat.id, error: String(err) });
    }
  }

  return docs;
}

const PLATFORM_FETCHERS: Record<RagPlatform, () => Promise<RagDocumentInput[]>> = {
  gmail: fetchGmailDocs,
  calendar: fetchCalendarDocs,
  drive: fetchDriveDocs,
  github: fetchGitHubDocs,
  discord: fetchDiscordDocs,
  telegram: fetchTelegramDocs,
};

// ──────────────────────────────────────────────
//  Ingestion / Sync
// ──────────────────────────────────────────────

async function upsertDocuments(userId: string, docs: RagDocumentInput[]): Promise<number> {
  if (docs.length === 0) return 0;
  const now = new Date();
  let count = 0;

  for (const doc of docs) {
    await db
      .insert(ragDocuments)
      .values({
        userId,
        platform: doc.platform,
        sourceType: doc.sourceType,
        externalId: doc.externalId,
        title: doc.title,
        content: doc.content,
        url: doc.url ?? null,
        metadata: doc.metadata ?? {},
        sourceTimestamp: doc.sourceTimestamp ?? null,
        syncedAt: now,
      })
      .onConflictDoUpdate({
        target: [ragDocuments.userId, ragDocuments.platform, ragDocuments.externalId],
        set: {
          title: doc.title,
          content: doc.content,
          url: doc.url ?? null,
          metadata: doc.metadata ?? {},
          sourceTimestamp: doc.sourceTimestamp ?? null,
          syncedAt: now,
        },
      });
    count++;
  }

  return count;
}

/** Sync live data for a single connected platform into Neon `rag_documents`. */
export async function syncPlatformDocuments(
  userId: string,
  platform: RagPlatform,
): Promise<PlatformSyncResult> {
  try {
    const docs = await PLATFORM_FETCHERS[platform]();
    const count = await upsertDocuments(userId, docs);
    logger.info("RAG sync completed", { userId, platform, count });
    return {
      platform,
      status: "synced",
      count,
      ...(platform === "discord"
        ? { note: "Discord OAuth syncs server list only; reading messages requires a Discord Bot." }
        : platform === "drive"
          ? { note: "Drive syncs file metadata only (drive.metadata.readonly scope)." }
          : {}),
    };
  } catch (err) {
    if (isNotConnectedError(err)) {
      return {
        platform,
        status: "skipped",
        count: 0,
        note: "Platform not connected.",
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("RAG sync failed", { userId, platform, error: message });
    return {
      platform,
      status: "error",
      count: 0,
      error: message,
    };
  }
}

/** Sync all 6 platforms (or a single selected platform) in parallel. */
export async function syncAllConnectedPlatforms(
  userId: string,
  selection: RagPlatformSelection = "all",
): Promise<PlatformSyncResult[]> {
  const targets: RagPlatform[] = selection === "all" ? [...RAG_PLATFORMS] : [selection];
  const settled = await Promise.allSettled(
    targets.map((platform) => syncPlatformDocuments(userId, platform)),
  );
  return settled.map((result, idx) => {
    if (result.status === "fulfilled") return result.value;
    return {
      platform: targets[idx],
      status: "error",
      count: 0,
      error: result.reason instanceof Error ? result.reason.message : String(result.reason),
    };
  });
}

/** Per-platform document counts + last synced timestamp for a user. */
export async function getRagStats(userId: string): Promise<RagStats> {
  const rows = await db
    .select({
      platform: ragDocuments.platform,
      count: sql<number>`count(*)::int`,
      lastSyncedAt: sql<string | null>`max(${ragDocuments.syncedAt})::text`,
    })
    .from(ragDocuments)
    .where(eq(ragDocuments.userId, userId))
    .groupBy(ragDocuments.platform);

  const platforms = RAG_PLATFORMS.reduce(
    (acc, p) => {
      acc[p] = { count: 0, lastSyncedAt: null };
      return acc;
    },
    {} as RagStats["platforms"],
  );

  let totalDocuments = 0;
  for (const row of rows) {
    const key = row.platform as RagPlatform;
    if (key in platforms) {
      const count = Number(row.count) || 0;
      platforms[key] = { count, lastSyncedAt: row.lastSyncedAt ?? null };
      totalDocuments += count;
    }
  }

  return { totalDocuments, platforms };
}

// ──────────────────────────────────────────────
//  Retrieval & Scoring
// ──────────────────────────────────────────────

export function tokenizeQuery(query: string): string[] {
  const raw = query
    .toLowerCase()
    .replace(/[^a-z0-9@._-]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
  return [...new Set(raw)];
}

export function scoreDocument(doc: Pick<RagDocumentRow, "title" | "content" | "platform" | "sourceTimestamp">, query: string, tokens: string[]): number {
  const titleLower = doc.title.toLowerCase();
  const contentLower = doc.content.toLowerCase();
  const fullLower = `${titleLower}\n${contentLower}`;
  const queryLower = query.toLowerCase().trim();

  let score = 0;

  // Exact phrase bonus
  if (queryLower.length >= 4 && fullLower.includes(queryLower)) {
    score += 10;
  }

  // Keyword / token overlap with title boost
  for (const token of tokens) {
    if (titleLower.includes(token)) score += 4;
    if (contentLower.includes(token)) score += 1.5;
  }

  // Recency decay (up to +2 points for items from today)
  if (doc.sourceTimestamp) {
    const ageHours = Math.max(0, (Date.now() - new Date(doc.sourceTimestamp).getTime()) / 3_600_000);
    score += 2 * Math.exp(-ageHours / (24 * 7));
  }

  return score;
}

/** Retrieve top-K indexed chunks for a user, filtered by platform if selected. */
export async function retrieveRelevantDocuments(args: {
  userId: string;
  query: string;
  platform?: RagPlatformSelection;
  limit?: number;
}): Promise<RagDocumentRow[]> {
  const { userId, query, platform = "all", limit = DEFAULT_RETRIEVE_LIMIT } = args;

  const condition =
    platform !== "all"
      ? and(eq(ragDocuments.userId, userId), eq(ragDocuments.platform, platform))
      : eq(ragDocuments.userId, userId);

  const candidates = await db
    .select()
    .from(ragDocuments)
    .where(condition)
    .orderBy(desc(ragDocuments.sourceTimestamp), desc(ragDocuments.syncedAt))
    .limit(180);

  if (candidates.length === 0) return [];

  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) {
    return candidates.slice(0, limit);
  }

  const ranked = candidates
    .map((doc) => ({ doc, score: scoreDocument(doc, query, tokens) }))
    .sort((a, b) => b.score - a.score);

  const matched = ranked.filter((item) => item.score > 2.0);
  if (matched.length > 0) {
    return matched.slice(0, limit).map((item) => item.doc);
  }

  // Broad query fallback: return the most recent docs for the selected scope.
  return candidates.slice(0, limit);
}

// ──────────────────────────────────────────────
//  Grounded RAG QA
// ──────────────────────────────────────────────

const DISCORD_MESSAGE_PATTERN = /\b(messages?|channels?|chat|dm|direct message|read .*discord|discord .*messages?)\b/i;

function buildRagSystemPrompt(platform: RagPlatformSelection): string {
  const scopeLabel =
    platform === "all"
      ? "ALL connected platforms (Gmail, Google Calendar, Google Drive, GitHub, Discord, Telegram)"
      : platform.toUpperCase();

  return [
    `You are BrieflyAI, a RAG-powered personal productivity assistant.`,
    `Scope: ${scopeLabel}.`,
    `Answer the user's question using ONLY the retrieved context documents provided below.`,
    `Rules:`,
    `- Ground every fact, date, sender, repo, issue, or file name in the retrieved context.`,
    `- Never invent or fabricate emails, events, files, issues, or messages.`,
    `- Structure your response cleanly with short headings and bullet points.`,
    `- Cite relevant source titles or platforms inline when helpful.`,
    `- If the retrieved context does not contain enough information to answer, state that honestly and suggest clicking "Sync Data" or connecting the relevant platform.`,
  ].join("\n");
}

function toRagSources(docs: RagDocumentRow[]): AIToolSource[] {
  return docs.map((d) => ({
    integration: d.platform as AIToolSource["integration"],
    type: d.sourceType,
    id: d.externalId,
    title: d.title,
    ...(d.url ? { url: d.url } : {}),
  }));
}

export async function answerWithRAG(args: {
  userId: string;
  query: string;
  platform?: RagPlatformSelection;
  history?: readonly string[];
  autoSyncIfEmpty?: boolean;
  groq?: GroqClient;
}): Promise<AIOrchestratorResult> {
  const platform: RagPlatformSelection = args.platform ?? "all";
  const query = args.query.trim();
  if (!query) throw new AppError("Message is required", 400, "invalid_request");

  const groq = args.groq ?? productionGroqClient;

  // Honest short-circuit for Discord message/channel reads
  if (platform === "discord" && DISCORD_MESSAGE_PATTERN.test(query)) {
    return {
      success: true,
      tool: "discord.botRequired",
      data: { title: DISCORD_BOT_REQUIRED_TITLE, message: DISCORD_BOT_REQUIRED_MESSAGE },
      sources: [],
      response: DISCORD_BOT_REQUIRED_MESSAGE,
      note: DISCORD_BOT_REQUIRED_TITLE,
      generatedAt: new Date().toISOString(),
    };
  }

  let docs = await retrieveRelevantDocuments({ userId: args.userId, query, platform });
  let syncResults: PlatformSyncResult[] | undefined;

  // Auto-ingest on first question when the selected scope has no indexed docs yet
  if (docs.length === 0 && args.autoSyncIfEmpty !== false) {
    syncResults = await syncAllConnectedPlatforms(args.userId, platform);
    docs = await retrieveRelevantDocuments({ userId: args.userId, query, platform });
  }

  const now = new Date().toISOString();
  if (docs.length === 0) {
    const scopeText = platform === "all" ? "any connected platform" : platform;
    return {
      success: true,
      tool: `rag.${platform}`,
      data: { retrievedCount: 0, platform, syncResults: syncResults ?? [] },
      sources: [],
      response: `I don't have any indexed data from **${scopeText}** yet. Connect ${platform === "all" ? "one or more platforms in Integrations" : `${platform} in Integrations`} and click **Sync Data** so I can answer questions from your live data.`,
      note: "No indexed documents found for the selected platform.",
      generatedAt: now,
    };
  }

  const contextPayload = sanitizeForLLM(
    docs.map((d, idx) => ({
      rank: idx + 1,
      platform: d.platform,
      type: d.sourceType,
      title: d.title,
      timestamp: d.sourceTimestamp ? new Date(d.sourceTimestamp).toISOString() : null,
      content: d.content,
    })),
  );

  const messages = [
    { role: "system" as const, content: buildRagSystemPrompt(platform) },
    ...(args.history && args.history.length > 0
      ? [{ role: "assistant" as const, content: `Previous conversation:\n${args.history.join("\n")}` }]
      : []),
    {
      role: "user" as const,
      content: `User question: ${query}\n\nRetrieved context documents (${docs.length}):\n${JSON.stringify(contextPayload)}`,
    },
  ];

  let responseText: string | null = null;
  let aiError: { code: string; message: string } | undefined;

  try {
    const completion = await groq.complete({
      messages,
      temperature: 0.2,
      maxTokens: 750,
    });
    responseText = completion.text.trim();
  } catch (err) {
    logger.warn("RAG: Groq completion failed; returning retrieved sources only", {
      error: err instanceof Error ? err.message : String(err),
    });
    aiError =
      err instanceof AppError
        ? { code: err.code ?? "ai_error", message: err.message }
        : { code: "ai_error", message: "AI summarization failed" };
  }

  const platformCounts: Record<string, number> = {};
  for (const d of docs) {
    platformCounts[d.platform] = (platformCounts[d.platform] ?? 0) + 1;
  }

  return {
    success: true,
    tool: `rag.${platform}`,
    data: {
      mode: "rag",
      platform,
      retrievedCount: docs.length,
      platformCounts,
      ...(syncResults ? { syncResults } : {}),
    },
    sources: toRagSources(docs),
    response: responseText,
    ...(aiError ? { aiError } : {}),
    generatedAt: now,
  };
}

