import { describe, expect, it } from "vitest";
import { buildReadingView, getRemainingLinks, type SignalLike } from "@/server/services/dailyView";

const s = (o: Partial<SignalLike>): SignalLike => ({
  title: "t",
  originalUrl: null,
  sourceUrl: "u",
  priority: "P1",
  suggestedPool: "knowledge_gap",
  finalPool: "knowledge_gap",
  readingPackStatus: "candidate",
  aihotSummary: "a",
  reason: "r",
  rawJson: "{}",
  ...o
});

describe("buildReadingView", () => {
  it("splits selected pack, candidates, and remaining with counts", () => {
    const view = buildReadingView([
      s({ readingPackStatus: "selected", title: "P" }),
      s({ readingPackStatus: "candidate", title: "C" }),
      s({ readingPackStatus: "not_selected", title: "N" })
    ]);
    expect(view.readingPack.map((x) => x.title)).toEqual(["P"]);
    expect(view.candidates.map((x) => x.title)).toEqual(["C"]);
    expect(view.selectedCount).toBe(1);
    expect(view.candidateCount).toBe(1);
    expect(view.remainingCount).toBe(2);
  });

  it("resolves summary and link from raw/fallbacks", () => {
    const view = buildReadingView([
      s({
        readingPackStatus: "selected",
        originalUrl: "orig",
        rawJson: JSON.stringify({ display_summary: "ds" })
      })
    ]);
    expect(view.readingPack[0].summary).toBe("ds");
    expect(view.readingPack[0].url).toBe("orig");
  });

  it("passes raw rationales and content tags through to signal views", () => {
    const view = buildReadingView([
      s({
        readingPackStatus: "selected",
        rawJson: JSON.stringify({
          priority_rationale: "High urgency",
          pool_rationale: "Good demo candidate",
          content_tags: ["agent", "workflow"]
        })
      })
    ]);

    expect(view.readingPack[0]).toMatchObject({
      priorityRationale: "High urgency",
      poolRationale: "Good demo candidate",
      contentTags: ["agent", "workflow"]
    });
  });
});

describe("getRemainingLinks", () => {
  it("keeps all non-selected items including P2 and archive for daily adjustment", () => {
    const links = getRemainingLinks([
      s({ readingPackStatus: "selected", priority: "P0", title: "in-pack" }),
      s({ readingPackStatus: "not_selected", priority: "P0", title: "p0" }),
      s({ readingPackStatus: "candidate", priority: "P1", title: "p1" }),
      s({ readingPackStatus: "not_selected", priority: "P2", title: "p2" }),
      s({ readingPackStatus: "not_selected", priority: "archive", title: "arch" })
    ]);
    expect(links.map((x) => x.title)).toEqual(["p0", "p1", "p2", "arch"]);
  });
});


describe("daily evidence and original AI recommendation", () => {
  it("distinguishes a human addition from the AI-selected count and preserves pending records", () => {
    const view = buildReadingView([
      s({ id: "human-add", readingPackStatus: "selected", rawJson: JSON.stringify({ reading_pack_status: "not_selected", metadata_status: "pending", aihot_summary_status: "pending_metadata", display_summary: "", original_verification: { status: "login_required", reason: "需要登录" } }), aihotSummary: "", reason: "只用于解释排除原因" }),
      s({ id: "ai-pick", readingPackStatus: "selected", rawJson: JSON.stringify({ reading_pack_status: "selected", original_verification: { status: "verified_content", checked_at: "2026-12-17T01:00:00Z" } }) })
    ]);
    expect(view.aiSelectedCount).toBe(1);
    expect(view.selectedCount).toBe(2);
    expect(view.collectedCount).toBe(2);
    expect(view.sourceVerifiedCount).toBe(1);
    expect(view.pendingMetadataCount).toBe(1);
    expect(view.readingPack[0]).toMatchObject({ aiReadingPackStatus: "not_selected", summary: "", metadataPending: true, sourceStatus: "login_required", exclusionReason: "只用于解释排除原因" });
  });

  it("exposes all 52 summaryless collected records when the AI pack is empty", () => {
    const signals = Array.from({ length: 52 }, (_, i) => s({ id: `pending-${i}`, priority: "P2", readingPackStatus: "not_selected", aihotSummary: "", rawJson: JSON.stringify({ metadata_status: "pending", display_summary: "" }) }));
    expect(buildReadingView(signals).selectedCount).toBe(0);
    expect(getRemainingLinks(signals)).toHaveLength(52);
    expect(getRemainingLinks(signals)[0].summary).toBe("");
  });
});
