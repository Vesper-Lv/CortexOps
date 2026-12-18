import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PracticePicker } from "@/components/dashboard/practice-picker";
import TodayPage from "@/app/dashboard/today/page";
import type { PracticeCandidate } from "@/server/services/poolRanking";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/server/actions/dailyPracticeActions", () => ({ updateDailyPracticeAction: vi.fn() }));

const mocks = vi.hoisted(() => ({ practice: vi.fn() }));
vi.mock("@/server/services/dailyPractice", () => ({ getDailyPractice: mocks.practice }));
vi.mock("@/server/services/dailyReport", () => ({ getDailyReport: vi.fn() }));
vi.mock("@/server/services/tasks", () => ({ listActiveTasks: async () => [] }));
vi.mock("@/server/services/dailyView", () => ({
  getDailyPageData: async (date: string) => ({
    date, remaining: [],
    view: { collectedCount: 0, sourceVerifiedCount: 0, pendingMetadataCount: 0, aiSelectedCount: 0, selectedCount: 0, remainingCount: 0, readingPack: [] }
  }),
  getAdjacentDailyDates: async () => ({ prevDate: null, nextDate: null, availableDates: [] })
}));

const candidate: PracticeCandidate = {
  id: "one", title: "工程候选", version: "2026-12-17T00:00:00.000Z", url: "https://github.com/test/demo",
  sourceDate: "2026-12-01", summary: "来源事实", suggestion: "记录安装失败时的回退步骤",
  rationale: "工程池条目，练习适配度高。", pendingTriage: true, taskId: null, effectivePool: "engineering", candidateStatus: "inbox"
};
const date = "2026-12-17";

it("shows actual suggestions, a replacement chooser, skip and explicit triage scope with at most three cards", () => {
  const candidates = Array.from({ length: 4 }, (_, index) => ({ ...candidate, id: String(index) }));
  const html = renderToStaticMarkup(createElement(PracticePicker, { date, practice: { entry: null, candidates, task: null, legacy: null, available: true } }));
  expect(html.match(/记录安装失败时的回退步骤/g)).toHaveLength(3);
  expect(html).toContain("来源事实");
  expect(html).toContain("练习适配度高");
  expect(html).toContain("来源日期 2026-12-01");
  expect(html).toContain("更换练习");
  expect(html).toContain('<option value="3">');
  expect(html).toContain("跳过练习");
  expect(html).toContain("确认分类并创建练习任务");
});

it("renders persisted confirmation and its exact task link after reload", () => {
  const html = renderToStaticMarkup(createElement(PracticePicker, { date, practice: {
    entry: { revision: "revision", createdAt: new Date(), decision: { status: "confirmed", choice: candidate, taskId: "test-task" } },
    candidates: [], legacy: null, available: false, task: { id: "test-task", title: "现有任务" }
  } }));
  expect(html).toContain("练习已确认");
  expect(html).toContain('href="/dashboard/tasks#task-test-task"');
  expect(html).not.toContain("确认分类并创建练习任务");
});

it("labels a routing-only candidate's pending goal before and after confirmation", () => {
  const choice = { ...candidate, suggestion: null, rationale: "保留为工程观察项" };
  const preview = renderToStaticMarkup(createElement(PracticePicker, { date, practice: {
    entry: null, candidates: [choice], task: null, legacy: null, available: true
  } }));
  const confirmed = renderToStaticMarkup(createElement(PracticePicker, { date, practice: {
    entry: { revision: "revision", createdAt: new Date(), decision: { status: "confirmed", choice, taskId: "pending-task" } },
    candidates: [], legacy: null, available: false, task: { id: "pending-task", title: "工程候选" }
  } }));
  for (const html of [preview, confirmed]) {
    expect(html).toContain("练习目标待补充");
    expect(html).toContain("推荐与分池依据 · 保留为工程观察项");
    expect(html).toContain("来源摘要 · 来源事实");
    expect(html).toContain('href="https://github.com/test/demo"');
    expect(html).toContain("来源日期 2026-12-01");
    expect(html).not.toContain("练习目标 ·");
  }
  expect(preview).toContain("确认分类并创建练习任务");
  expect(confirmed).toContain('href="/dashboard/tasks#task-pending-task"');
});

it("shows an unavailable day in Today without mounting practice controls", async () => {
  mocks.practice.mockResolvedValue({ available: false, legacy: null, entry: null, candidates: [], task: null });
  const html = renderToStaticMarkup(await TodayPage({ searchParams: Promise.resolve({ date }) }));
  expect(html).toContain("未找到这一天的日报或分拣记录。");
  expect(html).not.toContain("选择工程候选");
  expect(html).not.toContain("跳过练习");
});

it("shows a confirmed historical choice in Today without offering a new selection", async () => {
  mocks.practice.mockResolvedValue({
    available: false, entry: null, candidates: [], task: null,
    legacy: { index: 1, title: "历史已选方案", suggestion: "原来确认的目标", taskId: "historical", taskTitle: "历史任务" }
  });
  const html = renderToStaticMarkup(await TodayPage({ searchParams: Promise.resolve({ date }) }));
  expect(html).toContain("历史练习已确认");
  expect(html).toContain("原来确认的目标");
  expect(html).toContain('href="/dashboard/tasks#task-historical"');
  expect(html).not.toContain("跳过练习");
});

it("provides an honest empty recommendation state with a link to inspect the pool", () => {
  const html = renderToStaticMarkup(createElement(PracticePicker, { date, practice: {
    available: true, legacy: null, entry: null, candidates: [], task: null
  } }));
  expect(html).toContain("工程池暂无符合条件的候选");
  expect(html).toContain('href="/inbox/pools"');
  expect(html).not.toContain("确认并创建练习任务");
});
