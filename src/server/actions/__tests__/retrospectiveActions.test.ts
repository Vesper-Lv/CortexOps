import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ report: vi.fn(), signal: vi.fn(), task: vi.fn(), append: vi.fn(), draft: vi.fn(), finalize: vi.fn(), promote: vi.fn(), complete: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/db", () => ({ prisma: { dailyReport: { findUnique: mocks.report }, signal: { findUnique: mocks.signal }, task: { findUnique: mocks.task } } }));
vi.mock("@/server/services/dailyRecovery", async (original) => ({ ...await original<typeof import("@/server/services/dailyRecovery")>(), appendUsageEvent: mocks.append }));
vi.mock("@/server/services/review", () => ({ draftSignalEdit: mocks.draft, finalizeSignal: mocks.finalize }));
vi.mock("@/server/services/tasks", () => ({ promoteSignalToTask: mocks.promote, updateTaskStatus: mocks.complete }));
import { recordReportUsage, confirmHistoricalSignal, createHistoricalTask, completeHistoricalTask } from "@/server/actions/retrospectiveActions";
const day = "2026-11-30";
beforeEach(() => { vi.resetAllMocks(); mocks.report.mockResolvedValue({ date: day }); });
it("records report viewing separately from explicit reading without changing triage or tasks", async () => {
  await recordReportUsage(day, "view"); await recordReportUsage(day, "read");
  expect(mocks.append.mock.calls.map((c) => c[1].action)).toEqual(["view", "read"]);
  expect(mocks.append.mock.calls[0][1]).toEqual({ action: "view", report_date: day, entity_type: "daily_report", entity_id: day });
  expect(mocks.finalize).not.toHaveBeenCalled(); expect(mocks.complete).not.toHaveBeenCalled();
});
it("rejects actions on another report's signal and task before any write", async () => {
  mocks.signal.mockResolvedValue({ id: "s", stream: "daily", date: "2026-12-01" });
  mocks.task.mockResolvedValue({ id: "t", linkedSignalId: "s", linkedReportId: "2026-12-01" });
  await expect(confirmHistoricalSignal(day, "s", "product")).rejects.toThrow(/belong/);
  await expect(createHistoricalTask(day, "s")).rejects.toThrow(/belong/);
  await expect(completeHistoricalTask(day, "t")).rejects.toThrow(/belong/);
  expect(mocks.draft).not.toHaveBeenCalled(); expect(mocks.promote).not.toHaveBeenCalled(); expect(mocks.complete).not.toHaveBeenCalled();
});
it("uses existing confirmation audit and makes repeated completion a no-op", async () => {
  mocks.signal.mockResolvedValue({ id: "s", stream: "daily", date: day, suggestedPool: "product" });
  await confirmHistoricalSignal(day, "s", "engineering");
  expect(mocks.draft).toHaveBeenCalledWith("s", { type: "set_pool", pool: "engineering" });
  expect(mocks.finalize).toHaveBeenCalledWith("s"); expect(mocks.append).not.toHaveBeenCalled();
  mocks.task.mockResolvedValue({ id: "t", linkedReportId: day, status: "done" });
  await completeHistoricalTask(day, "t"); expect(mocks.complete).not.toHaveBeenCalled();
});
