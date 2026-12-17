import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ set: vi.fn(), confirm: vi.fn(), revalidate: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/server/services/review", () => ({ setDailyReadingMembership: mocks.set, finalizeReviewedSignals: mocks.confirm }));
import { confirmReviewedReadingAction, setDailyReadingMembershipAction } from "@/server/actions/reviewActions";

beforeEach(() => { vi.resetAllMocks(); });
describe("Dashboard reading actions", () => {
  it("passes explicit desired state and complete date-bound scope to the draft service", async () => {
    await setDailyReadingMembershipAction("2026-11-30", ["p2"], "selected");
    await setDailyReadingMembershipAction("2026-11-30", ["high"], "not_selected");
    expect(mocks.set.mock.calls).toEqual([["2026-11-30", ["p2"], "selected"], ["2026-11-30", ["high"], "not_selected"]]);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.revalidate).toHaveBeenCalledWith("/library/reports/2026-11-30");
  });
  it("confirms only reviewed IDs and returns the persisted confirmation count", async () => {
    mocks.confirm.mockResolvedValue(2);
    const versions = { added: "2026-12-17T00:00:00.000Z", removed: "2026-12-17T00:01:00.000Z" };
    expect(await confirmReviewedReadingAction("2026-11-30", ["added", "removed"], versions)).toEqual({ confirmed: 2 });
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
      .rejects.toThrow(/重新审阅/);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it("propagates scope rejection without reporting a saved state", async () => {
    mocks.set.mockRejectedValue(new Error("Every signal must belong to the target report date"));
    await expect(setDailyReadingMembershipAction("2026-11-30", ["foreign"], "selected")).rejects.toThrow(/belong/);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});
