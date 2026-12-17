import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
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
  it("keeps historical read-only reading packs free of edit controls", () => {
    const html = renderToStaticMarkup(createElement(ReadingPack, { items: buildReadingView([signal("historical", true)]).readingPack }));
    expect(html).not.toContain("移出阅读包");
    expect(html).toContain("核验时间 2026-12-17T00:00:00Z");
  });
});
