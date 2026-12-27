import { describe, expect, it } from "vitest";
import { scoreDocument, tokenizeQuery, RAG_PLATFORMS } from "@/lib/ai/rag";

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

  it("tokenizes queries and strips stop words", () => {
    const tokens = tokenizeQuery("What are my recent internship emails from Google?");
    expect(tokens).toContain("internship");
    expect(tokens).toContain("emails");
    expect(tokens).toContain("google");
    expect(tokens).not.toContain("what");
    expect(tokens).not.toContain("from");
    expect(tokens).not.toContain("recent");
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

