import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ signals: vi.fn(), tasks: vi.fn(), report: vi.fn(), data: vi.fn(), usage: vi.fn(), legacy: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/server/actions/retrospectiveActions", () => ({ recordReportUsage: vi.fn(), confirmHistoricalSignal: vi.fn(), createHistoricalTask: vi.fn(), completeHistoricalTask: vi.fn() }));
vi.mock("@/server/db", () => ({ prisma: { signal: { findMany: mocks.signals } } }));
vi.mock("@/server/services/tasks", () => ({ listReportTasks: mocks.tasks }));
vi.mock("@/server/services/dailyPractice", () => ({ getLegacyDailyPractice: mocks.legacy }));
vi.mock("@/server/services/reports", () => ({ getDailyReportDetail: mocks.report }));
vi.mock("@/server/services/dailyView", () => ({ getDailyPageData: mocks.data }));
vi.mock("@/server/services/dailyRecovery", () => ({ validDate: vi.fn(), readUsageEvents: mocks.usage }));
import DailyReportDetailPage from "@/app/library/reports/[date]/page";
import { RetrospectivePanel } from "@/components/library/retrospective-panel";

beforeEach(() => vi.resetAllMocks());
it.each([true, false])("shows persisted rationale for summaryless rows (metadata pending: %s)", async (pending) => {
  mocks.report.mockResolvedValue({ kind: "daily", fivePart: [], practices: [], sourceFile: "history.md" });
  mocks.data.mockResolvedValue({ view: { readingPack: [] } });
  mocks.usage.mockResolvedValue([]);
  mocks.tasks.mockResolvedValue([]);
  mocks.signals.mockResolvedValue([{ id: "collected", title: "待核验记录", originalUrl: "https://example.com", sourceUrl: null, aihotSummary: "", reason: "判断原因应独立", rawJson: JSON.stringify({ display_summary: pending ? "过期的来源摘要" : undefined, metadata_status: pending ? "pending" : undefined, original_verification: { status: "unverified", checked_at: "2026-12-17T03:00:00Z", historical_limitation: "verification_at_recovery_time" } }), finalPool: "archive", suggestedPool: "archive", humanStatus: "pending" }]);
  const html = renderToStaticMarkup(await DailyReportDetailPage({ params: Promise.resolve({ date: "2026-11-30" }) }));
  expect(html).toContain('href="/dashboard/today?date=2026-11-30"');
  expect(html).toContain("待核验记录");
  if (pending) expect(html).toContain("元数据待补全");
  expect(html).toContain("原文待核验");
  expect(html).toContain("核验时间 2026-12-17 11:00（北京时间）");
  expect(html).toContain("按补核时的结果记录");
  expect(html).not.toContain("verification_at_recovery_time");
  expect(html).toContain("来源摘要待补全");
  expect(html).toContain("判断依据：判断原因应独立");
  expect(html).not.toContain("过期的来源摘要");
});
it("identifies verified original-source evidence on retrospective entries", () => {
  const html = renderToStaticMarkup(createElement(RetrospectivePanel, { date: "2026-11-30", read: false, tasks: [], signals: [{ id: "verified", title: "已核验记录", originalUrl: "https://example.com", sourceUrl: null, displaySummary: "原文摘要", reason: null, finalPool: "archive", suggestedPool: "archive", humanStatus: "pending", metadataPending: false, sourceStatus: "verified_content" }] }));
  expect(html).toContain("原文内容已核验");
  expect(html).toContain("原文摘要");
});

it.each([{ practices: [] }, { practices: [{ index: 0, title: "历史练习", body: "保存的旧练习建议" }] }])(
  "renders the legacy practice section only when the report has old practice content",
  async ({ practices }) => {
    mocks.report.mockResolvedValue({ kind: "daily", fivePart: [], practices, sourceFile: "history.md" });
    mocks.data.mockResolvedValue({ view: { readingPack: [] } });
    mocks.usage.mockResolvedValue([]);
    mocks.tasks.mockResolvedValue([]);
    mocks.signals.mockResolvedValue([]);
    const html = renderToStaticMarkup(await DailyReportDetailPage({ params: Promise.resolve({ date: "2026-11-30" }) }));
    expect(html.includes("练习（只读）")).toBe(practices.length > 0);
    expect(html).not.toContain("今日练习暂无结构化内容");
  }
);

it("shows the historical confirmation and marker-linked task in Library", async () => {
  mocks.report.mockResolvedValue({ kind: "daily", fivePart: [], practices: [], sourceFile: "history.md" });
  mocks.data.mockResolvedValue({ view: { readingPack: [] } });
  mocks.usage.mockResolvedValue([]);
  mocks.tasks.mockResolvedValue([]);
  mocks.signals.mockResolvedValue([]);
  mocks.legacy.mockResolvedValue({
    title: "已存旧练习", suggestion: "保留的任务目标", taskId: "historical-task", taskTitle: "历史任务"
  });
  const html = renderToStaticMarkup(await DailyReportDetailPage({ params: Promise.resolve({ date: "2026-11-30" }) }));
  expect(html).toContain("历史练习已确认");
  expect(html).toContain("保留的任务目标");
  expect(html).toContain('href="/dashboard/tasks#task-historical-task"');
});
