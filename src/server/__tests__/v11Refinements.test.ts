import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prisma } from "@/server/db";
import { excerptAroundMatch, runGlobalSearch, stripMarkdown } from "@/server/services/globalSearch";
import {
  reloadFocusPolicyFromDisk,
  saveFocusRule,
  syncFocusPolicyToDisk
} from "@/server/services/focusRules";
import { getLongTermSystemHealth } from "@/server/services/systemHealth";

describe("v1.1 UX refinements (search dedup/cleanliness + Focus Rules write-through)", () => {
  let root = "";
  let runId = "";
  const createdSignalIds: string[] = [];
  const createdFocusIds: string[] = [];

  beforeEach(async () => {
    if (process.env.DATABASE_URL !== "file:/private/tmp/cortexops-dashboard-baseline.db") {
      throw new Error("Isolated temporary database required");
    }
    root = await mkdtemp(path.join(tmpdir(), "cortexops-v11-refine-"));
    const run = await prisma.importRun.create({ data: {} });
    runId = run.id;
  });

  afterEach(async () => {
    if (createdSignalIds.length > 0) {
      await prisma.signal.deleteMany({ where: { id: { in: createdSignalIds } } });
      createdSignalIds.length = 0;
    }
    if (createdFocusIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { entityType: "focus_rule" } });
      await prisma.focusRule.deleteMany({ where: { focusId: { in: createdFocusIds } } });
      createdFocusIds.length = 0;
    }
    if (runId) {
      await prisma.importRun.deleteMany({ where: { id: runId } });
    }
    await rm(root, { recursive: true, force: true });
  });

  it("strips markdown and excerpts around matched keyword tightly", () => {
    const clean = stripMarkdown("**Replit** 提前至 **2027 年上半年** 完成迁移");
    expect(clean).toBe("Replit 提前至 2027 年上半年 完成迁移");
    const snippet = excerptAroundMatch(
      "前缀文字".repeat(20) + "核心关键词 Replit 推出后量子加密" + "后缀文字".repeat(20),
      "Replit"
    );
    expect(snippet).toContain("Replit");
    expect(snippet.length).toBeLessThan(180);
  });

  it("global search avoids Daily Report duplicates, filters extracted_text file-tree noise, and labels Daily Report", async () => {
    const cleanSig = await prisma.signal.create({
      data: {
        recordKey: `test:search:${runId}:clean`,
        stream: "daily",
        date: "2026-12-06",
        title: "Replit PQC Upgrade UniqueToken99",
        aihotSummary: "Replit 为所有发布应用启用后量子加密。",
        readingPackStatus: "selected",
        suggestedPool: "product",
        finalPool: "product",
        rawJson: JSON.stringify({
          id: "clean",
          content_tags: ["security"],
          priority_rationale: "一手案例"
        }),
        sourceFile: "test.jsonl",
        sourceLine: 1,
        importRunId: runId
      }
    });
    const noisySig = await prisma.signal.create({
      data: {
        recordKey: `test:search:${runId}:noisy`,
        stream: "daily",
        date: "2026-12-06",
        title: "Unrelated Repo",
        aihotSummary: "Workflow tool.",
        readingPackStatus: "not_selected",
        suggestedPool: "archive",
        finalPool: "archive",
        rawJson: JSON.stringify({
          id: "noisy",
          original_verification: { extracted_text: ".editorconfig .env.UniqueToken99.example" }
        }),
        sourceFile: "test.jsonl",
        sourceLine: 2,
        importRunId: runId
      }
    });
    createdSignalIds.push(cleanSig.id, noisySig.id);

    const res = await runGlobalSearch("UniqueToken99", { dataRoot: root, includeRawBackups: false });
    expect(res.results).toHaveLength(1);
    expect(res.results[0]?.title).toContain("Replit");
    expect(res.results[0]?.badges).toContain("Daily Report");
    expect(res.results[0]?.kind).toBe("signal");

    const deep = await runGlobalSearch("UniqueToken99", { dataRoot: root, includeRawBackups: true });
    expect(deep.results).toHaveLength(2);
  });

  it("saves a Focus Rule in SQLite and atomically writes through to docs/focus-policy.md", async () => {
    const docsDir = path.join(root, "docs");
    await mkdir(docsDir, { recursive: true });
    await writeFile(path.join(docsDir, "focus-policy.md"), "# CortexOps Focus Policy\n\n## 4. Active Focus Rules\n", "utf8");

    const focusId = `focus-test-${runId.slice(-6)}`;
    createdFocusIds.push(focusId);
    await saveFocusRule({
      focusId,
      name: "Test Commercialization Focus",
      description: "Prioritize 2B pricing teardowns",
      status: "active",
      priorityBoost: "high",
      sourceTypes: ["official blog"],
      contentTags: ["business model", "GTM"],
      candidatePoolBoost: ["product"],
      appliesTo: ["daily_ai_pm"],
      startDate: "2026-12-19",
      endDate: null
    });

    const sync = await syncFocusPolicyToDisk(root);
    expect(sync.appended + sync.updated).toBeGreaterThanOrEqual(1);
    const written = await readFile(path.join(docsDir, "focus-policy.md"), "utf8");
    expect(written).toContain(`focus_id: ${focusId}`);
    expect(written).toContain("Test Commercialization Focus");

    const reloaded = await reloadFocusPolicyFromDisk(root);
    expect(reloaded.imported).toBeGreaterThanOrEqual(1);
  });

  it("reports Grok X as frozen for V2 on-demand validation in System Health", async () => {
    const health = await getLongTermSystemHealth(root);
    const grok = health.sources.find((s) => s.name.includes("Grok X"));
    expect(grok).toBeDefined();
    expect(grok?.status).toBe("frozen");
    expect(grok?.tier).toBe("V2 按需");
  });
});
