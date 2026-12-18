import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ runImport: vi.fn(), importManagedDays: vi.fn() }));
vi.mock("@/server/db", () => ({ prisma: {} }));
vi.mock("@/server/importers/runImport", () => ({ runImport: mocks.runImport }));
vi.mock("@/server/importers/managedRecoveryImport", () => ({ importManagedDays: mocks.importManagedDays }));
vi.mock("@/server/importers/prismaSignalRepository", () => ({ prismaSignalRepository: {} }));
vi.mock("@/server/importers/importSources", () => ({
  buildDefaultSources: async () => [], listDailyReportFiles: async () => [],
  listMonthlyReportFiles: async () => [], listWeeklyReportFiles: async () => []
}));
vi.mock("@/server/importers/importDailyReports", () => ({ importDailyReports: async () => ({}) }));
vi.mock("@/server/importers/importArchiveReports", () => ({ importArchiveReports: async () => ({}) }));
vi.mock("@/server/services/focusRules", () => ({
  refreshExpiredFocusRules: async () => undefined,
  importFocusPolicyFromMarkdown: async () => ({ imported: 0, skipped: 0 })
}));
import { POST } from "@/app/api/import/route";
describe("import HTTP outcome", () => {
  beforeEach(() => {
    mocks.runImport.mockReset().mockResolvedValue({ importRunId: "fixture-run", status: "success", errors: 0 });
    mocks.importManagedDays.mockReset().mockResolvedValue({ imported: [], errors: [] });
  });
  it.each(["failed", "partial"])("returns failure with the persisted %s summary", async (status) => {
    mocks.runImport.mockResolvedValue({ importRunId: "fixture-run", status, errors: 1 });
    const response = await POST();
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ status, errors: 1, importRunId: "fixture-run" });
  });
  it("returns failure when a managed date failed", async () => {
    mocks.importManagedDays.mockResolvedValue({ imported: [], errors: [{ date: "2026-12-02", error: "fixture failure" }] });
    expect((await POST()).status).toBe(500);
  });
  it("returns success when both import paths succeeded", async () => {
    expect((await POST()).status).toBe(200);
  });
});
