import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prisma } from "@/server/db";
import {
  recordCandidateMoveWithUndo,
  recordCandidatePriorityWithUndo,
  recordCandidatePromoteTaskWithUndo,
  recordCandidateWatchWithUndo,
  recordFocusRuleCreateOrUpdateWithUndo,
  recordFocusRuleStatusWithUndo,
  recordMemoCreateWithUndo,
  recordMemoDeleteWithUndo,
  recordMemoPromoteTaskWithUndo,
  recordMemoToggleWithUndo,
  recordMemoUpdateWithUndo,
  recordArtifactStatusWithUndo,
  recordTaskCreateWithUndo,
  recordTaskPromoteArtifactWithUndo,
  recordTaskStatusWithUndo,
  recordTaskUpdateWithUndo,
  recordTriageWithUndo,
  undoLatestEntry
} from "@/server/services/globalUndo";

describe("Global Web Undo Engine (LIFO multi-step atomic rollback)", () => {
  let root = "";
  let runId = "";
  let importRunId = "";
  const createdUndoIds: string[] = [];
  const createdSignalIds: string[] = [];
  const createdCandidateIds: string[] = [];
  const createdMemoIds: string[] = [];
  const createdTaskIds: string[] = [];
  const createdArtifactIds: string[] = [];
  const createdFocusIds: string[] = [];

  beforeEach(async () => {
    if (process.env.DATABASE_URL !== "file:/private/tmp/cortexops-dashboard-baseline.db") {
      throw new Error("Refusing to run against non-isolated database.");
    }
    root = await mkdtemp(path.join(tmpdir(), "cortexops-global-undo-"));
    runId = `gundo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const run = await prisma.importRun.create({ data: { status: "ok" } });
    importRunId = run.id;
  });

  afterEach(async () => {
    await prisma.undoEntry.deleteMany({ where: { id: { in: createdUndoIds } } }).catch(() => {});
    await prisma.artifact.deleteMany({ where: { id: { in: createdArtifactIds } } }).catch(() => {});
    await prisma.task.deleteMany({ where: { id: { in: createdTaskIds } } }).catch(() => {});
    await prisma.memo.deleteMany({ where: { id: { in: createdMemoIds } } }).catch(() => {});
    await prisma.candidate.deleteMany({ where: { id: { in: createdCandidateIds } } }).catch(() => {});
    await prisma.behaviorEvent.deleteMany({ where: { signalId: { in: createdSignalIds } } }).catch(() => {});
    await prisma.signal.deleteMany({ where: { id: { in: createdSignalIds } } }).catch(() => {});
    await prisma.focusRule.deleteMany({ where: { focusId: { in: createdFocusIds } } }).catch(() => {});
    if (importRunId) {
      await prisma.importRun.deleteMany({ where: { id: importRunId } }).catch(() => {});
    }
    createdUndoIds.length = 0;
    createdSignalIds.length = 0;
    createdCandidateIds.length = 0;
    createdMemoIds.length = 0;
    createdTaskIds.length = 0;
    createdArtifactIds.length = 0;
    createdFocusIds.length = 0;
    await rm(root, { recursive: true, force: true });
  });

  it("undoes Candidate Pools watch, move/drop, priority, and promote-to-task in LIFO order", async () => {
    const signal = await prisma.signal.create({
      data: {
        recordKey: `${runId}-sig`,
        stream: "daily",
        date: "2026-12-19",
        title: "Pool Undo Test Signal",
        priority: "P1",
        suggestedPool: "product",
        finalPool: "product",
        humanStatus: "confirmed",
        status: "confirmed",
        sourceFile: "test-global-undo.jsonl",
        sourceLine: 1,
        importRunId,
        rawJson: "{}"
      }
    });
    createdSignalIds.push(signal.id);

    const candidate = await prisma.candidate.create({
      data: {
        recordKey: `signal-sync:${signal.recordKey}`,
        poolName: "product_inspiration",
        title: "Pool Undo Test Signal",
        priority: "P1",
        suggestedPool: "product",
        finalPool: "product",
        humanStatus: "confirmed",
        status: "confirmed",
        sourceFile: "test-global-undo.jsonl",
        sourceLine: 1,
        importRunId,
        rawJson: "{}"
      }
    });
    createdCandidateIds.push(candidate.id);

    // 1. Watch candidate
    const uWatch = await recordCandidateWatchWithUndo(candidate.id);
    expect(uWatch?.undoId).toBeTruthy();
    if (uWatch) createdUndoIds.push(uWatch.undoId);
    expect((await prisma.candidate.findUnique({ where: { id: candidate.id } }))?.status).toBe("watching");

    // 2. Change priority P1 -> P0
    const uPrio = await recordCandidatePriorityWithUndo(candidate.id, "P0");
    if (uPrio) createdUndoIds.push(uPrio.undoId);
    expect((await prisma.candidate.findUnique({ where: { id: candidate.id } }))?.priority).toBe("P0");

    // 3. Promote to Task
    const uTask = await recordCandidatePromoteTaskWithUndo(candidate.id);
    expect(uTask?.undoId).toBeTruthy();
    if (uTask) {
      createdUndoIds.push(uTask.undoId);
      if (uTask.taskId) createdTaskIds.push(uTask.taskId);
    }
    expect(await prisma.task.findUnique({ where: { id: uTask!.taskId! } })).not.toBeNull();

    // 4. Move to drop (soft delete)
    const uDrop = await recordCandidateMoveWithUndo(candidate.id, "drop");
    if (uDrop) createdUndoIds.push(uDrop.undoId);
    expect((await prisma.candidate.findUnique({ where: { id: candidate.id } }))?.finalPool).toBe("drop");

    // Undo #4 (drop -> product)
    const r4 = await undoLatestEntry(uDrop!.undoId);
    expect(r4.ok).toBe(true);
    const afterDropUndo = await prisma.candidate.findUnique({ where: { id: candidate.id } });
    expect(afterDropUndo?.finalPool).toBe("product");
    expect(afterDropUndo?.status).toBe("watching");
    expect((await prisma.signal.findUnique({ where: { id: signal.id } }))?.finalPool).toBe("product");

    // Undo #3 (promote -> delete created task)
    const r3 = await undoLatestEntry(uTask!.undoId);
    expect(r3.ok).toBe(true);
    expect(await prisma.task.findUnique({ where: { id: uTask!.taskId! } })).toBeNull();

    // Undo #2 (priority P0 -> P1)
    const r2 = await undoLatestEntry(uPrio!.undoId);
    expect(r2.ok).toBe(true);
    expect((await prisma.candidate.findUnique({ where: { id: candidate.id } }))?.priority).toBe("P1");
    expect((await prisma.signal.findUnique({ where: { id: signal.id } }))?.priority).toBe("P1");

    // Undo #1 (watching -> confirmed)
    const r1 = await undoLatestEntry(uWatch!.undoId);
    expect(r1.ok).toBe(true);
    expect((await prisma.candidate.findUnique({ where: { id: candidate.id } }))?.status).toBe("confirmed");
    expect((await prisma.signal.findUnique({ where: { id: signal.id } }))?.status).toBe("confirmed");

    // Idempotent double-undo fails cleanly
    const rDup = await undoLatestEntry(uWatch!.undoId);
    expect(rDup.ok).toBe(false);
  });

  it("undoes Memo create, update, toggle, delete (full recreate), and promote-to-task", async () => {
    const uCreate = await recordMemoCreateWithUndo("Initial memo text", {
      sourceContext: "podcast",
      linkedUrl: "https://example.com/ep1"
    });
    expect(uCreate?.memoId).toBeTruthy();
    createdMemoIds.push(uCreate!.memoId);
    createdUndoIds.push(uCreate!.undoId);

    const uUpdate = await recordMemoUpdateWithUndo(uCreate!.memoId, "Edited memo text");
    createdUndoIds.push(uUpdate!.undoId);
    expect((await prisma.memo.findUnique({ where: { id: uCreate!.memoId } }))?.text).toBe("Edited memo text");

    const uToggle = await recordMemoToggleWithUndo(uCreate!.memoId);
    createdUndoIds.push(uToggle!.undoId);
    expect((await prisma.memo.findUnique({ where: { id: uCreate!.memoId } }))?.status).toBe("done");

    const uDelete = await recordMemoDeleteWithUndo(uCreate!.memoId);
    createdUndoIds.push(uDelete!.undoId);
    expect(await prisma.memo.findUnique({ where: { id: uCreate!.memoId } })).toBeNull();

    // Undo delete -> recreates exact memo
    const rDel = await undoLatestEntry(uDelete!.undoId);
    expect(rDel.ok).toBe(true);
    const restored = await prisma.memo.findUnique({ where: { id: uCreate!.memoId } });
    expect(restored?.text).toBe("Edited memo text");
    expect(restored?.status).toBe("done");
    expect(restored?.linkedUrl).toBe("https://example.com/ep1");

    // Undo toggle -> open
    await undoLatestEntry(uToggle!.undoId);
    expect((await prisma.memo.findUnique({ where: { id: uCreate!.memoId } }))?.status).toBe("open");

    // Promote memo -> task (deletes memo), then undo -> deletes task and recreates open memo
    const uProm = await recordMemoPromoteTaskWithUndo(uCreate!.memoId);
    createdUndoIds.push(uProm!.undoId);
    if (uProm?.taskId) createdTaskIds.push(uProm.taskId);
    expect(await prisma.memo.findUnique({ where: { id: uCreate!.memoId } })).toBeNull();
    expect(await prisma.task.findUnique({ where: { id: uProm!.taskId! } })).not.toBeNull();

    await undoLatestEntry(uProm!.undoId);
    expect(await prisma.task.findUnique({ where: { id: uProm!.taskId! } })).toBeNull();
    const restoredAfterPromUndo = await prisma.memo.findUnique({ where: { id: uCreate!.memoId } });
    expect(restoredAfterPromUndo?.status).toBe("open");
    expect(restoredAfterPromUndo?.linkedUrl).toBe("https://example.com/ep1");

    // Undo update -> Initial memo text
    await undoLatestEntry(uUpdate!.undoId);
    expect((await prisma.memo.findUnique({ where: { id: uCreate!.memoId } }))?.text).toBe("Initial memo text");

    // Undo create -> deletes memo
    await undoLatestEntry(uCreate!.undoId);
    expect(await prisma.memo.findUnique({ where: { id: uCreate!.memoId } })).toBeNull();
  });

  it("undoes Task create/update/status/promote-to-artifact and Artifact status", async () => {
    const uCreate = await recordTaskCreateWithUndo({
      title: "Build Global Undo",
      description: "Desc v1",
      priority: "P1"
    });
    createdTaskIds.push(uCreate.taskId);
    createdUndoIds.push(uCreate.undoId);

    const uStatus = await recordTaskStatusWithUndo(uCreate.taskId, "done");
    createdUndoIds.push(uStatus!.undoId);

    const uEdit = await recordTaskUpdateWithUndo(uCreate.taskId, { title: "Build Global Undo v2", priority: "P0" });
    createdUndoIds.push(uEdit!.undoId);

    const uArt = await recordTaskPromoteArtifactWithUndo(uCreate.taskId);
    createdUndoIds.push(uArt!.undoId);
    if (uArt?.artifactId) createdArtifactIds.push(uArt.artifactId);

    const uArtStat = await recordArtifactStatusWithUndo(uArt!.artifactId!, "published");
    createdUndoIds.push(uArtStat!.undoId);

    // Undo artifact status -> draft
    await undoLatestEntry(uArtStat!.undoId);
    expect((await prisma.artifact.findUnique({ where: { id: uArt!.artifactId! } }))?.status).toBe("draft");

    // Undo promote to artifact -> deletes artifact
    await undoLatestEntry(uArt!.undoId);
    expect(await prisma.artifact.findUnique({ where: { id: uArt!.artifactId! } })).toBeNull();

    // Undo task edit -> title & priority restored
    await undoLatestEntry(uEdit!.undoId);
    const tAfterEdit = await prisma.task.findUnique({ where: { id: uCreate.taskId } });
    expect(tAfterEdit?.title).toBe("Build Global Undo");
    expect(tAfterEdit?.priority).toBe("P1");

    // Undo task status -> inbox
    await undoLatestEntry(uStatus!.undoId);
    expect((await prisma.task.findUnique({ where: { id: uCreate.taskId } }))?.status).toBe("inbox");

    // Undo task create -> deleted
    await undoLatestEntry(uCreate.undoId);
    expect(await prisma.task.findUnique({ where: { id: uCreate.taskId } })).toBeNull();
  });

  it("undoes Focus Rule create and status mutations and syncs docs/focus-policy.md back", async () => {
    const docsDir = path.join(root, "docs");
    await mkdir(docsDir, { recursive: true });
    await writeFile(path.join(docsDir, "focus-policy.md"), "# Focus Policy\n\n## 4. Active Focus Rules\n", "utf8");

    const focusId = `focus-undo-${runId.slice(-6)}`;
    createdFocusIds.push(focusId);

    const uCreate = await recordFocusRuleCreateOrUpdateWithUndo(
      {
        focusId,
        name: "Undoable Focus Rule",
        description: "Test description",
        status: "active",
        priorityBoost: "high",
        sourceTypes: ["official blog"],
        contentTags: ["GTM"],
        candidatePoolBoost: ["product"],
        appliesTo: ["daily_ai_pm"],
        startDate: "2026-12-19",
        endDate: null
      },
      root
    );
    createdUndoIds.push(uCreate.undoId);

    const uPause = await recordFocusRuleStatusWithUndo(focusId, "pause", undefined, root);
    createdUndoIds.push(uPause!.undoId);
    expect((await prisma.focusRule.findUnique({ where: { focusId } }))?.status).toBe("paused");

    // Undo pause -> active + synced to disk
    await undoLatestEntry(uPause!.undoId, root);
    expect((await prisma.focusRule.findUnique({ where: { focusId } }))?.status).toBe("active");
    const mdAfterUnpause = await readFile(path.join(docsDir, "focus-policy.md"), "utf8");
    expect(mdAfterUnpause).toContain("status: active");

    // Undo create -> rule deleted from DB
    await undoLatestEntry(uCreate.undoId, root);
    expect(await prisma.focusRule.findUnique({ where: { focusId } })).toBeNull();
  });

  it("undoes Today quick triage via Global Undo and reverts Signal + BehaviorEvent", async () => {
    const signal = await prisma.signal.create({
      data: {
        recordKey: `${runId}-triage`,
        stream: "daily",
        date: "2026-12-19",
        title: "Triage Global Undo Test",
        priority: "P1",
        readingPackStatus: "selected",
        suggestedPool: "product",
        finalPool: "product",
        humanStatus: "pending",
        status: "inbox",
        sourceFile: "test-global-undo.jsonl",
        sourceLine: 2,
        importRunId,
        rawJson: JSON.stringify({ content_tags: ["GTM"] })
      }
    });
    createdSignalIds.push(signal.id);

    const res = await recordTriageWithUndo({ signalId: signal.id, action: "pool_assign", pool: "engineering" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    createdUndoIds.push(res.undoId);

    const after = await prisma.signal.findUnique({ where: { id: signal.id } });
    expect(after?.finalPool).toBe("engineering");
    expect(after?.humanStatus).toBe("changed");

    const undone = await undoLatestEntry(res.undoId);
    expect(undone.ok).toBe(true);
    const reverted = await prisma.signal.findUnique({ where: { id: signal.id } });
    expect(reverted?.finalPool).toBe("product");
    expect(reverted?.humanStatus).toBe("pending");
    expect(reverted?.status).toBe("inbox");
  });
});
