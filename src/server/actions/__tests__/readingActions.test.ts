import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ set: vi.fn(), confirm: vi.fn(), revalidate: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/server/services/review", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/server/services/review")>(),
  setDailyReadingMembership: mocks.set,
  finalizeReviewedSignals: mocks.confirm
}));
import { confirmReviewedReadingAction, setDailyReadingMembershipAction } from "@/server/actions/reviewActions";
import { DailyReadingError } from "@/server/services/review";

const date = "2026-11-30";
const reviewedVersion = { added: "2026-12-17T00:00:00.000Z" };

beforeEach(() => { vi.resetAllMocks(); });
describe("Dashboard reading actions", () => {
  it("passes explicit desired state and complete date-bound scope to the draft service", async () => {
    await expect(setDailyReadingMembershipAction("2026-11-30", ["p2"], "selected")).resolves.toEqual({ ok: true });
    await expect(setDailyReadingMembershipAction("2026-11-30", ["high"], "not_selected")).resolves.toEqual({ ok: true });
    expect(mocks.set.mock.calls).toEqual([["2026-11-30", ["p2"], "selected"], ["2026-11-30", ["high"], "not_selected"]]);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.revalidate).toHaveBeenCalledWith("/library/reports/2026-11-30");
  });
  it("confirms only reviewed IDs and returns the persisted confirmation count", async () => {
    mocks.confirm.mockResolvedValue(2);
    const versions = { added: "2026-12-17T00:00:00.000Z", removed: "2026-12-17T00:01:00.000Z" };
    expect(await confirmReviewedReadingAction("2026-11-30", ["added", "removed"], versions)).toEqual({ ok: true, confirmed: 2 });
    expect(mocks.confirm).toHaveBeenCalledWith("2026-11-30", ["added", "removed"], versions);
    expect(mocks.revalidate).toHaveBeenCalledWith("/settings/system-health");
  });
  it.each([
    undefined, null, [], {}, { added: "2026-12-17T00:00:00.000Z" },
    { added: "", removed: "2026-12-17T00:00:00.000Z" },
    { added: "2026-12-17T00:00:00.000Z", removed: true },
    { added: "2026-12-17T00:00:00.000Z", removed: "2026-12-17T00:00:00.000Z", extra: "2026-12-17T00:00:00.000Z" }
  ])("rejects a missing or invalid reviewed version map (%j)", async (versions) => {
    await expect(confirmReviewedReadingAction("2026-11-30", ["added", "removed"], versions as Record<string, string>))
      .resolves.toEqual({ ok: false, code: "stale_review", message: "请重新审阅所有待确认条目。" });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it("returns a scope rejection without reporting a saved state", async () => {
    const message = "Every signal must belong to the target report date";
    mocks.set.mockRejectedValue(new DailyReadingError("invalid_scope", message));
    await expect(setDailyReadingMembershipAction(date, ["foreign"], "selected"))
      .resolves.toEqual({ ok: false, code: "invalid_scope", message });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("returns the stale-review conflict with the service's refresh advice", async () => {
    const message = "条目已更新，请刷新并重新审阅本次确认范围。";
    mocks.confirm.mockRejectedValue(new DailyReadingError("stale_review", message));
    await expect(confirmReviewedReadingAction(date, ["added"], reviewedVersion))
      .resolves.toEqual({ ok: false, code: "stale_review", message });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("propagates unexpected failures from either service", async () => {
    const error = new Error("Database unavailable");
    mocks.set.mockRejectedValue(error);
    mocks.confirm.mockRejectedValue(error);
    await expect(setDailyReadingMembershipAction(date, ["added"], "selected")).rejects.toBe(error);
    await expect(confirmReviewedReadingAction(date, ["added"], reviewedVersion)).rejects.toBe(error);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});
