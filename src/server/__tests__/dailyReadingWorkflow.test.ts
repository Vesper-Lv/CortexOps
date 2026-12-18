import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import * as signalVersion from "@/server/signalVersion";
import { setDailyReadingMembership, finalizeReviewedSignals, draftSignalEdit, finalizeSignal } from "@/server/services/review";
import { createSignalRepository } from "@/server/importers/prismaSignalRepository";
import { runImport } from "@/server/importers/runImport";
import { moveCandidatePool, updateCandidatePriority, watchCandidate } from "@/server/services/candidatePools";
import { mapToSignal } from "@/server/importers/recordMapper";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { confirmReviewedReadingAction, setDailyReadingMembershipAction } from "@/server/actions/reviewActions";
import { getInboxToday } from "@/server/services/inboxView";

const date = "2099-03-03";
let runId: string;
let extraRunIds: string[];
let candidateIds: string[];
let ids: string[];
let recordKeys: string[];

async function signal(id: string, overrides: Record<string, unknown> = {}) {
  const value = { id: `${runId}-${id}`, date, title: id, priority: "P2", suggested_pool: "archive", final_pool: "archive", human_status: "pending", reading_pack_status: "not_selected", display_summary: "", ...overrides };
  const input = mapToSignal({ value, raw: JSON.stringify(value), line: 1 }, { stream: "daily", sourceFile: "test-daily-reading.jsonl" });
  const row = await prisma.signal.create({ data: { ...input, importRunId: runId } });
  ids.push(row.id);
  recordKeys.push(row.recordKey);
  return row;
}

beforeEach(async () => {
  runId = "";
  ids = [];
  recordKeys = [];
  extraRunIds = [];
  candidateIds = [];
  if (process.env.DATABASE_URL !== "file:/private/tmp/cortexops-dashboard-baseline.db") throw new Error("Isolated temporary database required");
  runId = (await prisma.importRun.create({ data: {} })).id;
});
afterEach(async () => {
  if (!runId) return;
  await prisma.auditLog.deleteMany({ where: { entityType: "candidate", entityId: { in: candidateIds } } });
  await prisma.candidate.deleteMany({ where: { recordKey: { in: recordKeys.map((key) => `signal-sync:${key}`) } } });
  await prisma.auditLog.deleteMany({ where: { entityType: "signal", entityId: { in: ids } } });
  await prisma.signal.deleteMany({ where: { OR: [{ id: { in: ids } }, { importRunId: { in: extraRunIds } }] } });
  await prisma.importRun.deleteMany({ where: { id: { in: [runId, ...extraRunIds] } } });
});

describe("date-bound reading drafts and reviewed scope", () => {
  it("adds P2 and removes high-confidence AI selections with idempotent desired states", async () => {
    const low = await signal("p2");
    const high = await signal("high", { priority: "P0", confidence: "high", reading_pack_status: "selected" });
    const unrelated = await signal("unrelated");
    const taskCount = await prisma.task.count({ where: { linkedSignalId: { in: ids } } });
    await setDailyReadingMembership(date, [low.id], "selected");
    await setDailyReadingMembership(date, [low.id], "selected");
    await setDailyReadingMembership(date, [high.id], "not_selected");
    await setDailyReadingMembership(date, [high.id], "not_selected");
    expect(await prisma.signal.findUnique({ where: { id: low.id } })).toMatchObject({ readingPackStatus: "selected", humanStatus: "pending", rawJson: low.rawJson });
    expect(await prisma.signal.findUnique({ where: { id: high.id } })).toMatchObject({ readingPackStatus: "not_selected", humanStatus: "pending", rawJson: high.rawJson });
    expect(await prisma.signal.findUnique({ where: { id: unrelated.id } })).toEqual(unrelated);
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids }, action: "draft_set_reading_pack" } })).toBe(2);
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids }, action: "finalize" } })).toBe(0);
    expect(await prisma.candidate.count({ where: { recordKey: { in: recordKeys.map((key) => `signal-sync:${key}`) } } })).toBe(0);
    expect(await prisma.task.count({ where: { linkedSignalId: { in: ids } } })).toBe(taskCount);
  });

  it("rejects the complete mixed-date scope before writing drafts or confirmations", async () => {
    const local = await signal("local");
    const foreign = await signal("foreign", { date: "2099-03-04" });
    await expect(setDailyReadingMembership(date, [local.id, foreign.id], "selected")).rejects.toThrow(/belong/);
    await expect(finalizeReviewedSignals(date, [local.id, foreign.id])).rejects.toThrow(/belong/);
    await expect(setDailyReadingMembership(date, [local.id, "missing"], "selected")).rejects.toThrow(/belong/);
    expect(await prisma.signal.findUnique({ where: { id: local.id } })).toEqual(local);
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids } } })).toBe(0);
  });

  it("rejects invalid dates and foreign rows at both public actions, while legacy single-row actions stay unscoped", async () => {
    const local = await signal("public-local");
    const otherDate = await signal("public-other-date", { date: "2099-03-04" });
    const otherStream = await signal("public-other-stream");
    await prisma.signal.update({ where: { id: otherStream.id }, data: { stream: "memory" } });
    const versions = Object.fromEntries([local, otherDate, otherStream].map((row) => [row.id, row.updatedAt.toISOString()]));
    const dateError = { ok: false, code: "invalid_date", message: "Invalid calendar date" };
    const scopeError = { ok: false, code: "invalid_scope", message: "Every signal must belong to the target report date" };
    for (const invalidDate of ["", undefined as unknown as string, "2099-02-30"]) {
      await expect(setDailyReadingMembershipAction(invalidDate, [local.id], "selected")).resolves.toEqual(dateError);
      await expect(confirmReviewedReadingAction(invalidDate, [local.id], { [local.id]: versions[local.id] })).resolves.toEqual(dateError);
    }
    for (const foreign of [otherDate, otherStream]) {
      const scope = [local.id, foreign.id];
      await expect(setDailyReadingMembershipAction(date, scope, "selected")).resolves.toEqual(scopeError);
      await expect(confirmReviewedReadingAction(date, scope, { [local.id]: versions[local.id], [foreign.id]: versions[foreign.id] })).resolves.toEqual(scopeError);
    }
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids } } })).toBe(0);
    await draftSignalEdit(otherStream.id, { type: "set_reading_pack", selected: true });
    await finalizeSignal(otherStream.id);
    expect(await prisma.signal.findUniqueOrThrow({ where: { id: otherStream.id } })).toMatchObject({ readingPackStatus: "selected", humanStatus: "changed" });
  });

  it("exposes legacy and pending Inbox rationale separately from source summaries", async () => {
    const legacy = await signal("legacy-rationale", { reason: "Legacy judgment" });
    const pending = await signal("pending-rationale", { reason: "Pending judgment", metadata_status: "pending" });
    const inbox = await getInboxToday(date);
    expect(inbox?.signals).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: legacy.id, reason: "Legacy judgment", summary: "" }),
      expect.objectContaining({ id: pending.id, reason: "Pending judgment", summary: "" })
    ]));
  });

  it("confirms only reviewed additions and removals and is idempotent under concurrent submissions", async () => {
    const added = await signal("added");
    const removed = await signal("removed", { reading_pack_status: "selected" });
    const unreviewed = await signal("unreviewed", { reading_pack_status: "selected" });
    await setDailyReadingMembership(date, [added.id], "selected");
    await setDailyReadingMembership(date, [removed.id], "not_selected");
    await Promise.all([
      finalizeReviewedSignals(date, [added.id, removed.id]),
      finalizeReviewedSignals(date, [added.id, removed.id])
    ]);
    await finalizeReviewedSignals(date, [added.id, removed.id]);
    expect(await prisma.signal.findUnique({ where: { id: unreviewed.id } })).toEqual(unreviewed);
    expect(await prisma.signal.findUnique({ where: { id: added.id } })).toMatchObject({ humanStatus: "changed", readingPackStatus: "selected" });
    expect(await prisma.signal.findUnique({ where: { id: removed.id } })).toMatchObject({ humanStatus: "changed", readingPackStatus: "not_selected" });
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids }, action: "finalize" } })).toBe(2);
    expect(await prisma.candidate.count({ where: { recordKey: { in: recordKeys.map((key) => `signal-sync:${key}`) } } })).toBe(2);
    expect(await prisma.task.count({ where: { linkedSignalId: { in: ids } } })).toBe(0);
  });

  it("rejects a stale reviewed snapshot for the whole scope and accepts idempotent confirmation retries", async () => {
    const first = await signal("snapshot-first");
    const second = await signal("snapshot-second");
    const staleVersions = { [first.id]: first.updatedAt.toISOString(), [second.id]: second.updatedAt.toISOString() };
    await setDailyReadingMembership(date, [second.id], "selected");
    await expect(confirmReviewedReadingAction(date, [first.id, second.id], staleVersions)).resolves.toEqual({
      ok: false, code: "stale_review", message: "条目已更新，请刷新并重新审阅本次确认范围。"
    });
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids }, action: "finalize" } })).toBe(0);
    const refreshed = await prisma.signal.findMany({ where: { id: { in: ids } } });
    const versions = Object.fromEntries(refreshed.map((row) => [row.id, row.updatedAt.toISOString()]));
    await Promise.all([finalizeReviewedSignals(date, ids, versions), finalizeReviewedSignals(date, ids, versions)]);
    expect(await finalizeReviewedSignals(date, ids, versions)).toBe(0);
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids }, action: "finalize" } })).toBe(2);
  });

  it("invalidates a pending reviewed version on linked candidate priority, status and pool edits", async () => {
    const row = await signal("linked");
    await finalizeSignal(row.id);
    await setDailyReadingMembership(date, [row.id], "selected");
    const candidate = await prisma.candidate.findUniqueOrThrow({ where: { recordKey: `signal-sync:${row.recordKey}` } });
    candidateIds.push(candidate.id);
    const read = () => prisma.signal.findUniqueOrThrow({ where: { id: row.id } });
    const pending = await read();

    const failSync = vi.spyOn(signalVersion, "nextSignalVersion").mockImplementationOnce(() => {
      throw new Error("Simulated linked Signal failure");
    });
    try {
      await expect(updateCandidatePriority(candidate.id, "P0")).rejects.toThrow("Simulated linked Signal failure");
      expect(await prisma.candidate.findUnique({ where: { id: candidate.id } })).toEqual(candidate);
      expect(await prisma.auditLog.count({ where: { entityType: "candidate", entityId: candidate.id } })).toBe(0);
      expect(await read()).toEqual(pending);
    } finally {
      failSync.mockRestore();
    }

    const clock = vi.spyOn(Date, "now").mockReturnValue(pending.updatedAt.getTime());
    try {
      await updateCandidatePriority(candidate.id, "P0");
      const prioritized = await read();
      expect(prioritized).toMatchObject({
        priority: "P0", humanStatus: "pending", updatedAt: new Date(pending.updatedAt.getTime() + 1)
      });
      await expect(confirmReviewedReadingAction(date, [row.id], {
        [row.id]: pending.updatedAt.toISOString()
      })).resolves.toEqual({ ok: false, code: "stale_review", message: "条目已更新，请刷新并重新审阅本次确认范围。" });

      await watchCandidate(candidate.id);
      const watched = await read();
      expect(watched).toMatchObject({
        status: "watching", updatedAt: new Date(prioritized.updatedAt.getTime() + 1)
      });
      await moveCandidatePool(candidate.id, "knowledge_gap");
      expect(await read()).toMatchObject({
        finalPool: "knowledge_gap", humanStatus: "changed", updatedAt: new Date(watched.updatedAt.getTime() + 1)
      });
    } finally {
      clock.mockRestore();
    }
  });

  it("repeated concurrent desired-state writes create one draft event", async () => {
    const row = await signal("concurrent");
    await Promise.all([setDailyReadingMembership(date, [row.id], "selected"), setDailyReadingMembership(date, [row.id], "selected")]);
    expect(await prisma.auditLog.count({ where: { entityId: row.id, action: "draft_set_reading_pack" } })).toBe(1);
  });
});

describe("AI reimport ownership", () => {
  it("refreshes untouched older rows with absent optional AI fields", async () => {
    const row = await signal("legacy", { final_pool: undefined, reading_pack_status: undefined });
    const value = { ...JSON.parse(row.rawJson), priority: "P1", reading_pack_status: "selected", final_pool: "knowledge_gap" };
    const input = mapToSignal({ value, raw: JSON.stringify(value), line: 1 }, { stream: "daily", sourceFile: "test-daily-reading.jsonl" });
    await createSignalRepository(prisma).upsertSignal({ ...input, importRunId: runId });
    expect(await prisma.signal.findUnique({ where: { id: row.id } })).toMatchObject({ priority: "P1", readingPackStatus: "selected", finalPool: "knowledge_gap" });
  });

  it("updates untouched AI fields on a new revision while preserving human drafts and confirmations", async () => {
    const untouched = await signal("untouched");
    const draft = await signal("draft");
    const confirmed = await signal("confirmed");
    const editedBack = await signal("edited-back");
    await setDailyReadingMembership(date, [draft.id, editedBack.id], "selected");
    await setDailyReadingMembership(date, [editedBack.id], "not_selected");
    await finalizeReviewedSignals(date, [confirmed.id]);
    const repo = createSignalRepository(prisma);
    for (const row of [untouched, draft, confirmed, editedBack]) {
      const value = { ...JSON.parse(row.rawJson), priority: "P1", suggested_pool: "knowledge_gap", final_pool: "knowledge_gap", reading_pack_status: "candidate", display_summary: "核验后的来源摘要", original_verification: { status: "verified_content" } };
      const input = mapToSignal({ value, raw: JSON.stringify(value), line: 1 }, { stream: "daily", sourceFile: "test-daily-reading.jsonl" });
      await repo.upsertSignal({ ...input, importRunId: runId });
    }
    expect(await prisma.signal.findUnique({ where: { id: untouched.id } })).toMatchObject({ priority: "P1", finalPool: "knowledge_gap", readingPackStatus: "candidate", humanStatus: "pending" });
    expect(await prisma.signal.findUnique({ where: { id: draft.id } })).toMatchObject({ priority: "P2", finalPool: "archive", readingPackStatus: "selected", humanStatus: "pending" });
    expect(await prisma.signal.findUnique({ where: { id: confirmed.id } })).toMatchObject({ priority: "P2", finalPool: "archive", readingPackStatus: "not_selected", humanStatus: "confirmed" });
    expect(await prisma.signal.findUnique({ where: { id: editedBack.id } })).toMatchObject({ readingPackStatus: "not_selected", priority: "P2" });
    const refreshedDraft = await prisma.signal.findUniqueOrThrow({ where: { id: draft.id } });
    expect(JSON.parse(refreshedDraft.rawJson)).toMatchObject({ reading_pack_status: "candidate", display_summary: "核验后的来源摘要" });
    expect(await prisma.auditLog.count({ where: { entityId: confirmed.id, action: "finalize" } })).toBe(1);
  });
});

describe("overlapping ordinary signal imports", () => {
  it.each(["existing", "new", "human draft"] as const)("recomputes ownership after a competing %s write", async (scenario) => {
    const row = scenario === "new" ? null : await signal("overlap");
    const revision = (priority: string, pool: string, membership: string) => {
      const value = {
        id: `${runId}-overlap`, date, title: "overlap", priority, human_status: "pending",
        final_pool: pool, reading_pack_status: membership
      };
      return {
        ...mapToSignal({ value, raw: JSON.stringify(value), line: 1 }, { stream: "daily", sourceFile: "test-daily-reading.jsonl" }),
        importRunId: runId
      };
    };
    const b = revision("P1", "knowledge_gap", "candidate");
    const c = revision("P0", "demo_replication", "selected");
    const repo = createSignalRepository(prisma);
    const readSignal = prisma.signal.findUnique.bind(prisma.signal);
    let didRead!: () => void;
    let resume!: () => void;
    const read = new Promise<void>((resolve) => { didRead = resolve; });
    const paused = new Promise<void>((resolve) => { resume = resolve; });
    const readSnapshot = async (args: Parameters<typeof readSignal>[0]) => {
      const snapshot = await readSignal(args);
      didRead();
      await paused;
      return snapshot;
    };
    // The repository only awaits this query. The paused test result needs no Prisma relation methods.
    const readSpy = vi.spyOn(prisma.signal, "findUnique")
      .mockImplementationOnce(readSnapshot as unknown as typeof readSignal);

    const losingImport = repo.upsertSignal(c);
    try {
      await Promise.race([read, losingImport]);
      await repo.upsertSignal(b);
      const winner = await readSignal({ where: { recordKey: b.recordKey } });
      if (!row && winner) {
        ids.push(winner.id);
        recordKeys.push(winner.recordKey);
      }
      expect(winner).toMatchObject({ priority: "P1", finalPool: "knowledge_gap", readingPackStatus: "candidate", rawJson: b.rawJson });
      if (scenario === "human draft" && row) {
        await setDailyReadingMembership(date, [row.id], "not_selected");
        await draftSignalEdit(row.id, { type: "set_priority", priority: "P2" });
      }
    } finally {
      resume();
      readSpy.mockRestore();
      await losingImport;
    }

    const expected = scenario === "human draft"
      ? { priority: "P2", finalPool: "knowledge_gap", readingPackStatus: "not_selected" }
      : { priority: "P0", finalPool: "demo_replication", readingPackStatus: "selected" };
    expect(await readSignal({ where: { recordKey: c.recordKey } })).toMatchObject({ ...expected, rawJson: c.rawJson });
    await repo.upsertSignal(c);
    expect(await readSignal({ where: { recordKey: c.recordKey } })).toMatchObject({ ...expected, rawJson: c.rawJson });
  });
});

describe("ordinary import retry exhaustion", () => {
  it.each([true, false])("finishes the run when an earlier row succeeded: %s", async (priorSuccess) => {
    const blocked = await signal("blocked");
    const repo = createSignalRepository(prisma);
    const createRun = repo.createImportRun;
    repo.createImportRun = async () => {
      const run = await createRun();
      extraRunIds.push(run.id);
      return run;
    };

    const path = "test-ordinary-retries.jsonl";
    const good = JSON.stringify({ id: `${runId}-good`, date });
    const bad = JSON.stringify({ id: blocked.externalId, date, title: "Unwritten revision" });
    const content = priorSuccess ? `${good}\n\n${bad}` : bad;
    const writes = vi.spyOn(prisma.signal, "updateMany").mockResolvedValue({ count: 0 });
    try {
      const summary = await runImport({ repo, readFile: async () => content }, [
        { stream: "daily", files: [{ path }] }
      ]);
      expect(writes).toHaveBeenCalledTimes(5);
      expect(summary).toMatchObject({
        importedSignals: priorSuccess ? 1 : 0,
        errors: 1,
        status: priorSuccess ? "partial" : "failed",
        notes: `${path}#${priorSuccess ? 3 : 1}: signal changed during import`
      });
      const saved = await prisma.importRun.findUniqueOrThrow({ where: { id: summary.importRunId } });
      expect(saved).toMatchObject({
        status: summary.status, errors: 1, importedSignals: summary.importedSignals,
        notes: summary.notes, finishedAt: expect.any(Date)
      });
      expect(await prisma.signal.count({ where: { importRunId: saved.id } })).toBe(summary.importedSignals);
      expect(await prisma.signal.findUnique({ where: { id: blocked.id } })).toEqual(blocked);
    } finally {
      writes.mockRestore();
    }
  });
});
