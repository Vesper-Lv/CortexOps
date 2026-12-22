import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();

vi.mock("@/server/db", () => ({
  prisma: {
    signal: {
      findMany: (...args: unknown[]) => findMany(...args)
    }
  }
}));

import { listDailyReportSignals } from "@/server/services/reports";

describe("listDailyReportSignals", () => {
  beforeEach(() => {
    findMany.mockReset();
  });

  it("queries daily signals for the requested date in source order", async () => {
    findMany.mockResolvedValue([]);
    await listDailyReportSignals("2026-12-20");
    expect(findMany).toHaveBeenCalledWith({
      where: { stream: "daily", date: "2026-12-20" },
      orderBy: { sourceLine: "asc" },
      select: {
        id: true,
        title: true,
        originalUrl: true,
        sourceUrl: true,
        aihotSummary: true,
        reason: true,
        rawJson: true,
        finalPool: true,
        suggestedPool: true,
        humanStatus: true
      }
    });
  });

  it("maps display summary and source status from raw JSON", async () => {
    findMany.mockResolvedValue([
      {
        id: "sig-1",
        title: "A real title",
        originalUrl: "https://example.org/a",
        sourceUrl: "https://aihot.news/items/a",
        aihotSummary: "fallback summary",
        reason: "kept",
        rawJson: JSON.stringify({
          display_summary: "curated summary",
          original_verification: { status: "verified", reason: "ok", checked_at: "2026-12-20T00:00:00Z" }
        }),
        finalPool: "product",
        suggestedPool: "product",
        humanStatus: "confirmed"
      }
    ]);

    const [item] = await listDailyReportSignals("2026-12-20");
    expect(item.displaySummary).toBe("curated summary");
    expect(item.sourceStatus).toBe("verified");
    expect(item.metadataPending).toBe(false);
    expect(item.reason).toBe("kept");
  });

  it("degrades pending or invalid raw JSON without throwing", async () => {
    findMany.mockResolvedValue([
      {
        id: "sig-pending",
        title: "Pending",
        originalUrl: null,
        sourceUrl: null,
        aihotSummary: "should hide",
        reason: null,
        rawJson: JSON.stringify({ metadata_status: "pending" }),
        finalPool: null,
        suggestedPool: null,
        humanStatus: "pending"
      },
      {
        id: "sig-bad",
        title: "Broken",
        originalUrl: null,
        sourceUrl: null,
        aihotSummary: "also hide",
        reason: null,
        rawJson: "{not-json",
        finalPool: null,
        suggestedPool: null,
        humanStatus: "pending"
      }
    ]);

    const items = await listDailyReportSignals("2026-12-20");
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.displaySummary).toBe("");
      expect(item.metadataPending).toBe(true);
      expect(item.sourceStatus).toBe("unverified");
    }
  });
});
