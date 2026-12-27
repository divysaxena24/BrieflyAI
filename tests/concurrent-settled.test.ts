import { describe, expect, it } from "vitest";
import { createConcurrencyLimiter, settleTasks } from "@/lib/utils/concurrency";

describe("Promise.allSettled concurrency helper", () => {
  it("returns all fulfilled values when every operation succeeds", async () => {
    const res = await settleTasks([
      { label: "gmail", run: async () => ({ count: 10 }) },
      { label: "calendar", run: async () => ({ count: 2 }) },
      { label: "github", run: async () => ({ count: 15 }) },
    ]);

    expect(res.allSucceeded).toBe(true);
    expect(res.allFailed).toBe(false);
    expect(res.rejected).toHaveLength(0);
    expect(res.fulfilled.map((f) => f.label)).toEqual(["gmail", "calendar", "github"]);
  });

  it("preserves fulfilled results on partial failure without interrupting healthy tasks", async () => {
    const res = await settleTasks([
      { label: "gmail", run: async () => "ok-gmail" },
      {
        label: "github",
        run: async () => {
          throw new Error("GitHub API rate limit");
        },
      },
      { label: "drive", run: async () => "ok-drive" },
    ]);

    expect(res.allSucceeded).toBe(false);
    expect(res.allFailed).toBe(false);
    expect(res.fulfilled).toEqual([
      { label: "gmail", value: "ok-gmail" },
      { label: "drive", value: "ok-drive" },
    ]);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].label).toBe("github");
  });

  it("reports allFailed when every task rejects", async () => {
    const res = await settleTasks([
      { label: "gmail", run: async () => Promise.reject(new Error("401")) },
      { label: "calendar", run: async () => Promise.reject(new Error("503")) },
    ]);

    expect(res.allFailed).toBe(true);
    expect(res.allSucceeded).toBe(false);
    expect(res.fulfilled).toHaveLength(0);
    expect(res.rejected).toHaveLength(2);
  });

  it("enforces bounded concurrency while running tasks in parallel", async () => {
    let active = 0;
    let maxActive = 0;
    const limiter = createConcurrencyLimiter(2);

    const runOne = (id: number) =>
      limiter(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 20));
        active--;
        return id;
      });

    const out = await Promise.all([runOne(1), runOne(2), runOne(3), runOne(4), runOne(5)]);
    expect(out).toEqual([1, 2, 3, 4, 5]);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(maxActive).toBeGreaterThan(1);
  });
});

