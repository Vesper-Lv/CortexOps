import { describe, expect, it } from "vitest";
import { findSectionByPath, navigationSections } from "@/shared/navigation";

describe("v1.1 5-area navigation", () => {
  it("exposes exactly 5 top-level sections without Inbox, Backlog, Library, or Ideas", () => {
    expect(navigationSections.map((s) => s.key)).toEqual([
      "dashboard",
      "podcasts",
      "workspace",
      "tools",
      "settings"
    ]);
    const allLabels = navigationSections.flatMap((s) => s.children.map((c) => c.label));
    expect(allLabels).not.toContain("Backlog");
    expect(allLabels).not.toContain("Ideas");
    expect(allLabels).not.toContain("Inbox");
  });

  it("highlights cross-path routes accurately under Workspace, Dashboard, Podcasts, Tools, and Settings", () => {
    expect(findSectionByPath("/dashboard/today")?.key).toBe("dashboard");
    expect(findSectionByPath("/dashboard/weekly")?.key).toBe("dashboard");
    expect(findSectionByPath("/dashboard/monthly")?.key).toBe("dashboard");
    expect(findSectionByPath("/podcasts")?.key).toBe("podcasts");
    expect(findSectionByPath("/inbox/pools")?.key).toBe("workspace");
    expect(findSectionByPath("/inbox/memo")?.key).toBe("workspace");
    expect(findSectionByPath("/dashboard/tasks")?.key).toBe("workspace");
    expect(findSectionByPath("/library/artifacts")?.key).toBe("workspace");
    expect(findSectionByPath("/tools/models")?.key).toBe("tools");
    expect(findSectionByPath("/settings")?.key).toBe("settings");
    expect(findSectionByPath("/settings/focus-rules")?.key).toBe("settings");
    expect(findSectionByPath("/settings/system-health")?.key).toBe("settings");
    // Legacy direct links fall back gracefully without crashing
    expect(findSectionByPath("/inbox/backlog")?.key).toBe("workspace");
    expect(findSectionByPath("/library/reports")?.key).toBe("workspace");
  });
});
