import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PracticePicker } from "@/components/dashboard/practice-picker";
import type { PracticeCandidate } from "@/server/services/poolRanking";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/server/actions/dailyPracticeActions", () => ({ updateDailyPracticeAction: vi.fn() }));

const candidate: PracticeCandidate = {
  id: "one", title: "工程候选", version: "2026-12-17T00:00:00.000Z", url: "https://github.com/test/demo",
  sourceDate: "2026-12-01", summary: "来源事实", suggestion: "记录安装失败时的回退步骤",
  rationale: "工程池条目，练习适配度高。", pendingTriage: true, taskId: null, effectivePool: "engineering", candidateStatus: "inbox"
};
const date = "2026-12-17";

it("shows actual suggestions, a replacement chooser, skip and explicit triage scope with at most three cards", () => {
  const candidates = Array.from({ length: 4 }, (_, index) => ({ ...candidate, id: String(index) }));
  const html = renderToStaticMarkup(createElement(PracticePicker, { date, practice: { entry: null, candidates, task: null } }));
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
    candidates: [], task: { id: "test-task", title: "现有任务" }
  } }));
  expect(html).toContain("练习已确认");
  expect(html).toContain('href="/dashboard/tasks#task-test-task"');
  expect(html).not.toContain("确认分类并创建练习任务");
});
