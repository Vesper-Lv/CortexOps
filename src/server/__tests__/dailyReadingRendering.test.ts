import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReadingControls } from "@/components/dashboard/reading-item-actions";

const review = vi.hoisted(() => ({
  versions: undefined as Map<string, string> | undefined,
  controls: undefined as ReadingControls | undefined
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      if (review.versions && initial instanceof Map) {
        return [review.versions, (update: (previous: Map<string, string>) => Map<string, string>) => {
          review.versions = update(review.versions!);
        }];
      }
      return react.useState(initial);
    }
  };
});
vi.mock("@/components/dashboard/remaining-links", async (original) => {
  const { RemainingLinks } = await original<typeof import("@/components/dashboard/remaining-links")>();
  return { RemainingLinks: (props: Parameters<typeof RemainingLinks>[0]) => {
    review.controls = props.controls;
    return RemainingLinks(props);
  } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/server/actions/reviewActions", () => ({ confirmReviewedReadingAction: vi.fn(), setDailyReadingMembershipAction: vi.fn() }));
import { DailyReadingWorkflow } from "@/components/dashboard/daily-reading-workflow";
import { ReadingPack } from "@/components/dashboard/reading-pack";
import { buildReadingView, getRemainingLinks, type SignalLike } from "@/server/services/dailyView";

const signal = (id: string, selected = false): SignalLike => ({ id, title: id, sourceUrl: "https://example.com", originalUrl: null, priority: "P2", suggestedPool: "archive", finalPool: "archive", readingPackStatus: selected ? "selected" : "not_selected", aihotSummary: "", reason: "待核验，暂缓推荐", rawJson: JSON.stringify({ reading_pack_status: "not_selected", metadata_status: "pending", original_verification: { status: "login_required", checked_at: "2026-12-17T00:00:00Z" } }) });

describe("Today reading controls", () => {
  it("renders all 52 pending records, add controls, and an initially empty explicit confirmation scope", () => {
    const signals = Array.from({ length: 52 }, (_, i) => signal(`collected-${i}`));
    const html = renderToStaticMarkup(createElement(DailyReadingWorkflow, { date: "2026-11-30", items: buildReadingView(signals).readingPack, remaining: getRemainingLinks(signals) }));
    expect(html.match(/加入阅读包<\/button>/g)).toHaveLength(52);
    expect(html).toContain("全部未入选记录 52 条");
    expect(html).toContain("确认本次已审阅决定 · 2026-11-30 · 0 条");
    expect(html).toContain("原文待核验 · login_required");
    expect(html).toContain("元数据待补全");
    expect(html).toContain("来源摘要待补全");
    expect(html).toContain("添加或调整阅读条目");
  });
  it("renders removal on every selected card and retains addition access", () => {
    const signals = [signal("added", true), signal("remaining")];
    const html = renderToStaticMarkup(createElement(DailyReadingWorkflow, { date: "2026-11-30", items: buildReadingView(signals).readingPack, remaining: getRemainingLinks(signals) }));
    expect(html).toContain("移出阅读包</button>");
    expect(html).toContain("人工草稿待确认");
    expect(html).toContain("AI 原始建议未入选");
    expect(html).toContain("加入阅读包</button>");
  });
  it("clears only the stale checkmark and confirmation scope after another tab changes a reviewed row", () => {
    const before = new Date("2026-12-17T00:00:00.000Z");
    const after = new Date("2026-12-17T00:01:00.000Z");
    const a = { ...signal("item A", true), updatedAt: before };
    const b = { ...signal("item B"), updatedAt: before };
    const render = (rows: SignalLike[]) => renderToStaticMarkup(createElement(DailyReadingWorkflow, {
      date: "2026-11-30", items: buildReadingView(rows).readingPack, remaining: getRemainingLinks(rows)
    }));
    review.versions = new Map();
    try {
      render([a, b]);
      review.controls!.onReviewedChange("item A", before.toISOString());
      review.controls!.onReviewedChange("item B", before.toISOString());
      expect(render([a, b])).toContain("确认上述 2 条决定");
      const updatedA = { ...a, readingPackStatus: "not_selected", updatedAt: after };
      const refreshed = render([updatedA, b]);
      expect(refreshed).toContain("确认上述 1 条决定");
      expect(refreshed).not.toContain("item A · 保留在未入选清单");
      expect(review.controls!.reviewedIds).toEqual(new Set(["item B"]));
      expect(review.versions.get("item A")).toBe(before.toISOString());
      review.controls!.onReviewedChange("item A", after.toISOString());
      expect(render([updatedA, b])).toContain("item A · 保留在未入选清单");
    } finally {
      review.versions = undefined;
      review.controls = undefined;
    }
  });
  it("keeps historical read-only reading packs free of edit controls", () => {
    const html = renderToStaticMarkup(createElement(ReadingPack, { items: buildReadingView([signal("historical", true)]).readingPack }));
    expect(html).not.toContain("移出阅读包");
    expect(html).toContain("核验时间 2026-12-17T00:00:00Z");
  });
});
