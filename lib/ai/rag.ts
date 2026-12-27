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
import { settleTasks } from "@/lib/utils/concurrency";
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
/** Auto-refresh indexed RAG context when older than 5 minutes. */
export const RAG_STALE_AFTER_MS = 5 * 60 * 1000;
/** Token budget for Groq RAG responses (accounts for reasoning tokens). */
const RAG_MAX_TOKENS = 1500;
/** Deduplicate concurrent syncs per user + platform scope. */
const inFlightSyncs = new Map<string, Promise<PlatformSyncResult[]>>();
const STOP_WORDS = new Set([
  // Articles / pronouns / auxiliaries / prepositions
  "the", "and", "for", "with", "that", "this", "from", "your", "have", "has",
  "what", "when", "where", "which", "who", "whom", "whose", "how", "why",
  "are", "was", "were", "been", "being", "will", "would", "could", "should",
  "can", "may", "might", "about", "into", "over", "after", "before", "all",
  "any", "some", "our", "their", "his", "her", "its", "you", "me", "my",
  "they", "them", "those", "these", "does", "did", "doing", "out",
  "right", "now", "across", "there", "also", "just", "only", "more", "most",
  // Conversational / request verbs
  "show", "give", "tell", "find", "get", "list", "please", "summarize",
  "summary", "briefing", "prepare", "coming", "attending", "reply", "sent",
  "send", "received", "receive", "modified", "updated", "edited", "stored",
  "open", "new", "focus", "using", "used", "need", "check", "look",
  // Temporal / generic scope terms (handled by structured filters / recency)
  "latest", "recent", "recently", "today", "tomorrow", "yesterday", "week",
  "month", "days", "day", "next", "upcoming", "future", "past", "schedule",
  "event", "events", "meeting", "meetings", "deadline", "deadlines",
  // Platform / entity nouns (already scoped by platform filter)
  "email", "emails", "mail", "mails", "inbox", "unread", "important",
  "priority", "urgent", "calendar", "drive", "file", "files", "document",
  "documents", "github", "repo", "repos", "repository", "repositories",
  "issue", "issues", "discord", "server", "servers", "telegram", "message",
  "messages", "chat", "chats",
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

/** Format an ISO/date timestamp compactly for Calendar source titles. */
export function formatEventTimeLabel(
  value: string | number | Date | null | undefined,
  timeZone?: string,
): string {
  const date = toDate(value);
  if (!date) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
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
    const baseTitle = truncate(e.summary || "(Untitled event)", 200);
    const timeLabel = formatEventTimeLabel(e.start);
    const title = timeLabel ? truncate(`${baseTitle} · ${timeLabel}`, 240) : baseTitle;
    return {
      platform: "calendar",
      sourceType: "event",
      externalId: `calendar:${e.id}`,
      title,
      content: truncate(
        `Event: ${e.summary ?? "Untitled"}\nStart: ${e.start ?? ""}\nEnd: ${e.end ?? ""}\nLocation: ${e.location ?? ""}\nOrganizer: ${e.organizer?.displayName ?? e.organizer?.email ?? ""}\nAttendees: ${attendees}\nDescription: ${e.description ?? ""}`,
      ),
      url: e.htmlLink ?? null,
      metadata: { start: e.start, end: e.end, location: e.location, status: e.status },
      sourceTimestamp: toDate(e.start),
    };
  });
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function toDriveRagDoc(f: {
  id: string;
  name: string;
  mimeType: string;
  size?: number | null;
  modifiedTime?: string | null;
  createdTime?: string | null;
  webViewLink?: string | null;
}): RagDocumentInput {
  return {
    platform: "drive",
    sourceType: "file",
    externalId: `drive:${f.id}`,
    title: truncate(f.name || "Untitled file", 240),
    content: truncate(
      `File: ${f.name}\nType: ${f.mimeType}\nSize: ${formatBytes(f.size)} (${f.size ?? "unknown"} bytes)\nModified: ${f.modifiedTime ?? ""}\nCreated: ${f.createdTime ?? ""}\nNote: Metadata only (drive.metadata.readonly scope).`,
    ),
    url: f.webViewLink ?? null,
    metadata: { mimeType: f.mimeType, size: f.size ?? null },
    sourceTimestamp: toDate(f.modifiedTime ?? f.createdTime),
  };
}

async function fetchDriveDocs(): Promise<RagDocumentInput[]> {
  // Fetch actual files (exclude folders so subfolders like __pycache__ don't crowd out real docs).
  const res = await DriveService.listFiles({
    pageSize: 50,
    q: "mimeType != 'application/vnd.google-apps.folder' and trashed = false",
    orderBy: "modifiedTime desc",
  });
  return res.files.map(toDriveRagDoc);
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

  // Pull open issues from up to 5 most recently updated non-fork repos concurrently.
  const topRepos = reposRes.repositories.filter((r) => !r.isFork).slice(0, 5);
  const issueBatch = await settleTasks(
    topRepos.map((r) => ({
      label: r.fullName,
      run: async () => {
        const [owner, repo] = r.fullName.split("/");
        if (!owner || !repo) return [] as RagDocumentInput[];
        const issuesRes = await GitHubService.listIssues(owner, repo, { state: "open", perPage: 10 });
        return (issuesRes.issues ?? []).map((issue): RagDocumentInput => ({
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
        }));
      },
    })),
    { concurrency: 5 },
  );

  for (const item of issueBatch.fulfilled) {
    docs.push(...item.value);
  }
  if (issueBatch.rejected.length > 0) {
    logger.warn("RAG GitHub partial issue fetch failure", {
      failedRepos: issueBatch.rejected.map((f) => f.label),
      succeededRepos: issueBatch.fulfilled.length,
    });
  }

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
    url: `https://discord.com/channels/${g.id}`,
    metadata: { guildId: g.id, owner: g.owner, memberCount: g.memberCount },
    sourceTimestamp: toDate(g.joinedAt),
  }));
}

function toTelegramRagDoc(
  chat: { id: number; title?: string | null; username?: string | null; type?: string | null },
  msg: { id: number; senderName?: string | null; text?: string | null; date?: string | null },
): RagDocumentInput {
  const label = chat.title || chat.username || `Chat ${chat.id}`;
  const sender = msg.senderName ?? "Unknown";
  const timeLabel = formatEventTimeLabel(msg.date);
  const titleBase = `${label} - ${sender}`;
  const url = chat.username ? `https://t.me/${chat.username}/${msg.id}` : null;
  return {
    platform: "telegram",
    sourceType: "message",
    externalId: `telegram:${chat.id}:${msg.id}`,
    title: truncate(timeLabel ? `${titleBase} · ${timeLabel}` : titleBase, 240),
    content: truncate(
      `Chat: ${label} (${chat.type ?? "chat"})\nFrom: ${sender}\nDate: ${msg.date ?? ""}\nText: ${msg.text || "[media/non-text message]"}`,
    ),
    url,
    metadata: { chatId: chat.id, chatTitle: label, chatUsername: chat.username ?? null, messageId: msg.id },
    sourceTimestamp: toDate(msg.date),
  };
}

async function fetchTelegramDocs(): Promise<RagDocumentInput[]> {
  const chatsRes = await TelegramService.listChats();
  const targetChats = chatsRes.chats.slice(0, 10);

  const batch = await settleTasks(
    targetChats.map((chat) => ({
      label: String(chat.id),
      run: async () => {
        // Request up to 100 and keep the newest 20 (Telegram /getUpdates returns oldest-first).
        const msgRes = await TelegramService.listMessages(String(chat.id), 100);
        const newest = [...(msgRes.messages ?? [])]
          .sort((a, b) => {
            const ta = toDate(a.date)?.getTime() ?? 0;
            const tb = toDate(b.date)?.getTime() ?? 0;
            return tb - ta;
          })
          .slice(0, 20);
        return newest.map((msg) => toTelegramRagDoc(chat, msg));
      },
    })),
    { concurrency: 4 },
  );

  if (batch.rejected.length > 0) {
    logger.warn("RAG Telegram partial chat fetch failure", {
      failedChats: batch.rejected.map((f) => f.label),
      succeededChats: batch.fulfilled.length,
    });
  }
  if (batch.allFailed) {
    throw new AppError("Failed to fetch messages from all Telegram chats", 502, "telegram_error");
  }

  return batch.fulfilled.flatMap((item) => item.value);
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
    // Remove previously cached Drive folder entries so only real files remain indexed.
    if (platform === "drive") {
      await db
        .delete(ragDocuments)
        .where(
          and(
            eq(ragDocuments.userId, userId),
            eq(ragDocuments.platform, "drive"),
            sql`${ragDocuments.metadata}->>'mimeType' = 'application/vnd.google-apps.folder'`,
          ),
        );
    }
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

/** Sync all 6 platforms (or a single selected platform) in parallel (deduped). */
export async function syncAllConnectedPlatforms(
  userId: string,
  selection: RagPlatformSelection = "all",
): Promise<PlatformSyncResult[]> {
  const key = `${userId}:${selection}`;
  const existing = inFlightSyncs.get(key);
  if (existing) return existing;

  const targets: RagPlatform[] = selection === "all" ? [...RAG_PLATFORMS] : [selection];
  const promise = settleTasks(
    targets.map((platform) => ({
      label: platform,
      run: () => syncPlatformDocuments(userId, platform),
    })),
    { concurrency: 6 },
  )
    .then((batch) => {
      const results: PlatformSyncResult[] = targets.map((platform) => {
        const hit = batch.fulfilled.find((f) => f.label === platform);
        if (hit) return hit.value;
        const fail = batch.rejected.find((r) => r.label === platform);
        return {
          platform,
          status: "error" as const,
          count: 0,
          error: fail?.error instanceof Error ? fail.error.message : String(fail?.error ?? "Unknown error"),
        };
      });

      const synced = results.filter((r) => r.status === "synced").length;
      const errored = results.filter((r) => r.status === "error").length;
      const skipped = results.filter((r) => r.status === "skipped").length;
      if (errored > 0) {
        logger.warn("RAG sync completed with partial failures", {
          selection,
          synced,
          errored,
          skipped,
        });
      }
      return results;
    })
    .finally(() => {
      inFlightSyncs.delete(key);
    });

  inFlightSyncs.set(key, promise);
  return promise;
}

/** Return the most recent `synced_at` timestamp for a user + platform scope. */
export async function getLastSyncedAt(
  userId: string,
  platform: RagPlatformSelection = "all",
): Promise<Date | null> {
  const condition =
    platform !== "all"
      ? and(eq(ragDocuments.userId, userId), eq(ragDocuments.platform, platform))
      : eq(ragDocuments.userId, userId);

  const rows = await db
    .select({ lastSyncedAt: sql<string | null>`max(${ragDocuments.syncedAt})::text` })
    .from(ragDocuments)
    .where(condition);

  return toDate(rows[0]?.lastSyncedAt ?? null);
}

/** True when indexed context is missing or older than `staleAfterMs`. */
export function isRagContextStale(
  lastSyncedAt: Date | null,
  staleAfterMs = RAG_STALE_AFTER_MS,
  nowMs = Date.now(),
): boolean {
  if (!lastSyncedAt) return true;
  return nowMs - lastSyncedAt.getTime() > staleAfterMs;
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

function normalizeToken(token: string): string {
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

export function tokenizeQuery(query: string): string[] {
  const raw = query
    .toLowerCase()
    .replace(/[^a-z0-9@._-]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token))
    .map(normalizeToken)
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

/** Helper to read `metadata.labelIds` safely. */
function getLabelIds(doc: Pick<RagDocumentRow, "metadata">): string[] {
  const meta = doc.metadata;
  if (!meta || typeof meta !== "object") return [];
  const raw = (meta as Record<string, unknown>).labelIds;
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
}

/** Detect calendar date-range intent in a natural-language query. */
export function parseCalendarDateWindow(
  query: string,
  now = new Date(),
): { start: Date; end: Date; label: string } | null {
  const lower = query.toLowerCase();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfToday = new Date(startOfToday.getTime() + 86_400_000 - 1);

  if (/\btoday\b/.test(lower)) {
    return { start: startOfToday, end: endOfToday, label: "today" };
  }
  if (/\btomorrow\b/.test(lower)) {
    const start = new Date(startOfToday.getTime() + 86_400_000);
    const end = new Date(start.getTime() + 86_400_000 - 1);
    return { start, end, label: "tomorrow" };
  }
  if (/\b(this week|next 7 days|next seven days)\b/.test(lower)) {
    return {
      start: startOfToday,
      end: new Date(startOfToday.getTime() + 7 * 86_400_000),
      label: "the next 7 days",
    };
  }
  if (/\b(next 30 days|this month|next month)\b/.test(lower)) {
    return {
      start: startOfToday,
      end: new Date(startOfToday.getTime() + 30 * 86_400_000),
      label: "the next 30 days",
    };
  }
  return null;
}

/** Retrieve top-K indexed chunks for a user, filtered by platform + metadata intent. */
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

  let candidates = await db
    .select()
    .from(ragDocuments)
    .where(condition)
    .orderBy(desc(ragDocuments.sourceTimestamp), desc(ragDocuments.syncedAt))
    .limit(180);

  if (candidates.length === 0) return [];

  const lower = query.toLowerCase();
  const wantsUnread = /\bunread\b/.test(lower);
  const wantsImportant = /\b(important|priority|urgent|reply)\b/.test(lower);

  // Structured Gmail label pre-filtering
  if (platform === "gmail" || (platform === "all" && (wantsUnread || wantsImportant))) {
    if (wantsUnread) {
      const unread = candidates.filter((d) =>
        d.platform === "gmail" ? getLabelIds(d).includes("UNREAD") : true,
      );
      if (unread.some((d) => d.platform === "gmail")) {
        candidates = unread;
      }
    }
    if (wantsImportant) {
      const important = candidates.filter((d) =>
        d.platform === "gmail" ? getLabelIds(d).includes("IMPORTANT") : true,
      );
      if (important.some((d) => d.platform === "gmail")) {
        candidates = important;
      }
    }
  }

  // Structured Calendar date-range filtering
  if (platform === "calendar") {
    const window = parseCalendarDateWindow(query);
    if (window) {
      const inWindow = candidates.filter((d) => {
        if (!d.sourceTimestamp) return false;
        const ts = new Date(d.sourceTimestamp).getTime();
        return ts >= window.start.getTime() && ts <= window.end.getTime();
      });
      if (inWindow.length > 0) {
        candidates = inWindow.sort((a, b) => {
          const ta = a.sourceTimestamp ? new Date(a.sourceTimestamp).getTime() : 0;
          const tb = b.sourceTimestamp ? new Date(b.sourceTimestamp).getTime() : 0;
          return ta - tb;
        });
        return candidates.slice(0, limit);
      }
      // Keep upcoming events sorted ascending so the model can honestly report
      // "nothing today, next events are on ...".
      const upcoming = candidates
        .filter((d) => d.sourceTimestamp && new Date(d.sourceTimestamp).getTime() >= window.start.getTime())
        .sort((a, b) => new Date(a.sourceTimestamp!).getTime() - new Date(b.sourceTimestamp!).getTime());
      if (upcoming.length > 0) return upcoming.slice(0, limit);
    }
  }

  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) {
    // Broad / recency query (e.g. "most recent emails", "summarize my inbox").
    if (platform === "gmail" && wantsImportant) {
      return [...candidates]
        .sort((a, b) => {
          const aImp = getLabelIds(a).includes("IMPORTANT") ? 1 : 0;
          const bImp = getLabelIds(b).includes("IMPORTANT") ? 1 : 0;
          if (aImp !== bImp) return bImp - aImp;
          const ta = a.sourceTimestamp ? new Date(a.sourceTimestamp).getTime() : 0;
          const tb = b.sourceTimestamp ? new Date(b.sourceTimestamp).getTime() : 0;
          return tb - ta;
        })
        .slice(0, limit);
    }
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
    `You are BrieflyAI, a professional executive productivity assistant.`,
    `Scope: ${scopeLabel}.`,
    `Answer the user's question using ONLY the retrieved context documents provided below.`,
    `Formatting rules:`,
    `- Ground every fact, date, sender, repo, issue, or file name in the retrieved context. Never fabricate data.`,
    `- Use clean ## headings followed by concise bullet points (- **Label** - detail), or a clean markdown table when comparing multiple items with 2+ attributes.`,
    `- Put blank lines before and after headings, lists, and tables.`,
    `- Do NOT include bracketed citations like 【...】 - clickable source cards are rendered separately below.`,
    `- Do NOT use em dashes (—); always use a normal dash (-).`,
    `- Do NOT use emojis or decorative symbols.`,
    `- Do NOT use horizontal rules (---).`,
    `- Keep the tone crisp, concise, and professional.`,
    `- If the retrieved context does not contain enough information, state that clearly in one sentence.`,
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

  let syncResults: PlatformSyncResult[] | undefined;

  // Keep RAG context fresh: auto-sync when empty OR older than RAG_STALE_AFTER_MS.
  const lastSyncedAt = await getLastSyncedAt(args.userId, platform);
  const shouldSync =
    args.autoSyncIfEmpty !== false && isRagContextStale(lastSyncedAt);

  if (shouldSync) {
    syncResults = await syncAllConnectedPlatforms(args.userId, platform);
  }

  let docs = await retrieveRelevantDocuments({ userId: args.userId, query, platform });

  // Live Drive filename search fallback: catches specific files outside the top 50 recent cache.
  if (platform === "drive" && args.autoSyncIfEmpty !== false) {
    const tokens = tokenizeQuery(query);
    const hasTitleMatch =
      tokens.length > 0 &&
      docs.some((d) => tokens.some((t) => d.title.toLowerCase().includes(t)));
    if (tokens.length > 0 && !hasTitleMatch) {
      try {
        const safeTerm = tokens[0].replace(/'/g, "\\'");
        const searchRes = await DriveService.searchFiles(
          `name contains '${safeTerm}' and trashed = false`,
          15,
        );
        if (searchRes.files.length > 0) {
          await upsertDocuments(args.userId, searchRes.files.map(toDriveRagDoc));
          docs = await retrieveRelevantDocuments({ userId: args.userId, query, platform });
        }
      } catch (err) {
        logger.debug("RAG live Drive search fallback skipped", { error: String(err) });
      }
    }
  }

  // Safety fallback if a platform had docs removed during refresh or scope mismatch
  if (docs.length === 0 && !shouldSync && args.autoSyncIfEmpty !== false) {
    syncResults = await syncAllConnectedPlatforms(args.userId, platform);
    docs = await retrieveRelevantDocuments({ userId: args.userId, query, platform });
  }

  // Live Telegram message search fallback: catches matching messages not in the recent 20/chat cache.
  if (platform === "telegram" && args.autoSyncIfEmpty !== false) {
    const tokens = tokenizeQuery(query);
    const hasMatch =
      tokens.length > 0 &&
      docs.some((d) =>
        tokens.some(
          (t) => d.title.toLowerCase().includes(t) || d.content.toLowerCase().includes(t),
        ),
      );
    if (tokens.length > 0 && !hasMatch) {
      try {
        const searchRes = await TelegramService.searchMessages({ query: tokens[0], limit: 15 });
        if (searchRes.messages.length > 0) {
          const fallbackDocs = searchRes.messages.map((msg) =>
            toTelegramRagDoc({ id: msg.chatId }, msg),
          );
          await upsertDocuments(args.userId, fallbackDocs);
          docs = await retrieveRelevantDocuments({ userId: args.userId, query, platform });
        }
      } catch (err) {
        logger.debug("RAG live Telegram search fallback skipped", { error: String(err) });
      }
    }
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
      maxTokens: RAG_MAX_TOKENS,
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

