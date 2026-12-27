import { describe, expect, it } from "vitest";
import {
  formatEventTimeLabel,
  isRagContextStale,
  parseCalendarDateWindow,
  RAG_PLATFORMS,
  RAG_STALE_AFTER_MS,
  scoreDocument,
  tokenizeQuery,
} from "@/lib/ai/rag";

describe("RAG engine helpers", () => {
  it("lists all 6 supported integration platforms", () => {
    expect([...RAG_PLATFORMS]).toEqual([
      "gmail",
      "calendar",
      "drive",
      "github",
      "discord",
      "telegram",
    ]);
  });

  it("tokenizes queries and strips stop words including conversational verbs", () => {
    const tokens = tokenizeQuery("What are my recent internship emails from Google?");
    expect(tokens).toContain("internship");
    expect(tokens).toContain("google");
    expect(tokens).not.toContain("what");
    expect(tokens).not.toContain("from");
    expect(tokens).not.toContain("recent");
    expect(tokens).not.toContain("emails");

    expect(tokenizeQuery("Who sent me emails most recently and what were they about?")).toEqual([]);
  });

  it("parses calendar date-range windows accurately", () => {
    const now = new Date("2026-12-27T10:00:00Z");
    expect(parseCalendarDateWindow("What's on my calendar today?", now)?.label).toBe("today");
    expect(parseCalendarDateWindow("What meetings tomorrow?", now)?.label).toBe("tomorrow");
    expect(parseCalendarDateWindow("Summarize my schedule for the next 7 days", now)?.label).toBe(
      "the next 7 days",
    );
    expect(parseCalendarDateWindow("Any deadlines in the next 30 days?", now)?.label).toBe(
      "the next 30 days",
    );
    expect(parseCalendarDateWindow("Tell me about my trains", now)).toBeNull();
  });

  it("formats calendar timestamps into readable labels", () => {
    const label = formatEventTimeLabel("2026-12-31T05:25:00+05:30", "Asia/Kolkata");
    expect(label).toContain("Dec");
    expect(label).toContain("31");
    expect(label).toContain("5:25");
    expect(formatEventTimeLabel(null)).toBe("");
  });

  it("detects stale or missing RAG context accurately", () => {
    const now = Date.now();
    expect(isRagContextStale(null, RAG_STALE_AFTER_MS, now)).toBe(true);
    expect(isRagContextStale(new Date(now - RAG_STALE_AFTER_MS - 1000), RAG_STALE_AFTER_MS, now)).toBe(true);
    expect(isRagContextStale(new Date(now - 60_000), RAG_STALE_AFTER_MS, now)).toBe(false);
  });

  it("scores title and exact-phrase matches above unrelated documents", () => {
    const tokens = tokenizeQuery("internship interview");
    const relevant = {
      title: "Internship Interview Invitation",
      content: "We would love to schedule your internship interview next Monday.",
      platform: "gmail",
      sourceTimestamp: new Date(),
    };
    const unrelated = {
      title: "Weekly Grocery Receipt",
      content: "Total paid: $42.10 at local store.",
      platform: "gmail",
      sourceTimestamp: new Date(),
    };

    expect(scoreDocument(relevant, "internship interview", tokens)).toBeGreaterThan(
      scoreDocument(unrelated, "internship interview", tokens),
    );
  });

  it("boosts newer documents over older ones when relevance matches", () => {
    const tokens = tokenizeQuery("roadmap");
    const newer = {
      title: "Q4 Roadmap",
      content: "Updated roadmap milestones.",
      platform: "drive",
      sourceTimestamp: new Date(),
    };
    const older = {
      title: "Q4 Roadmap",
      content: "Updated roadmap milestones.",
      platform: "drive",
      sourceTimestamp: new Date(Date.now() - 30 * 86_400_000),
    };

    expect(scoreDocument(newer, "roadmap", tokens)).toBeGreaterThan(
      scoreDocument(older, "roadmap", tokens),
    );
  });
});

