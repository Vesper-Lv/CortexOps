import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DailyReadingWorkflow } from "@/components/dashboard/daily-reading-workflow";
import { getRemainingLinks } from "@/server/services/dailyView";
import { confirmReviewedReadingAction, setDailyReadingMembershipAction } from "@/server/actions/reviewActions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/server/actions/reviewActions", () => ({
  confirmReviewedReadingAction: vi.fn(),
  setDailyReadingMembershipAction: vi.fn()
}));

const remaining = getRemainingLinks([{
  id: "pending",
  title: "待核验条目",
  sourceUrl: "https://example.com/article",
  originalUrl: null,
  priority: "P2",
  suggestedPool: "archive",
  finalPool: null,
  readingPackStatus: "not_selected",
  aihotSummary: "已收集的来源摘要",
  reason: null,
  rawJson: JSON.stringify({ metadata_status: "pending" })
}]);

function render(date: string) {
  return renderToStaticMarkup(createElement(DailyReadingWorkflow, { date, items: [], remaining }));
}

it("renders a labeled search and a compact inventory with pending records and explicit confirmation", () => {
  const html = render("2026-11-30");
  expect(html).toMatch(/<label[^>]*>搜索未入选记录<input[^>]*type="search"/);
  expect(html).toContain("全部未入选记录 1 条");
  expect(html).toContain("待核验条目</a>");
  expect(html).toContain(">P2</span>");
  expect(html).toContain(">archive</span>");
  expect(html).toContain("元数据待补全");
  expect(html).toContain("原文待核验");
  expect(html).toMatch(/<details class="[^"]*"><summary[^>]*>摘要与 AI 初始判断<\/summary><p[^>]*>已收集的来源摘要/);
  expect(html).toContain("确认本次已审阅决定 · 2026-11-30 · 0 条");
});

it("distinguishes the historical content date from actual action time at Shanghai midnight", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-17T16:00:00Z"));
    const historical = render("2026-12-17");
    expect(historical).toContain('正在审阅历史内容，内容日期为 <time dateTime="2026-12-17">2026-12-17</time>');
    expect(historical).toContain("本次审阅在当前进行，确认按实际提交时间记录。");
    expect(render("2026-12-18")).not.toContain("正在审阅历史内容");
    expect(confirmReviewedReadingAction).not.toHaveBeenCalled();
    expect(setDailyReadingMembershipAction).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
