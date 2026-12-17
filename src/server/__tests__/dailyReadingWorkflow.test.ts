import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { setDailyReadingMembership, finalizeReviewedSignals } from "@/server/services/review";
import { createSignalRepository } from "@/server/importers/prismaSignalRepository";
import { mapToSignal } from "@/server/importers/recordMapper";

const date = "2099-03-03";
let runId: string;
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
  if (!process.env.DATABASE_URL?.startsWith("file:/private/tmp/")) throw new Error("Isolated temporary database required");
  runId = (await prisma.importRun.create({ data: {} })).id;
  ids = [];
  recordKeys = [];
});
afterEach(async () => {
  await prisma.candidate.deleteMany({ where: { recordKey: { in: recordKeys.map((key) => `signal-sync:${key}`) } } });
  await prisma.auditLog.deleteMany({ where: { entityType: "signal", entityId: { in: ids } } });
  await prisma.signal.deleteMany({ where: { id: { in: ids } } });
  await prisma.importRun.delete({ where: { id: runId } });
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
    await expect(finalizeReviewedSignals(date, [first.id, second.id], staleVersions)).rejects.toThrow(/重新审阅/);
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids }, action: "finalize" } })).toBe(0);
    const refreshed = await prisma.signal.findMany({ where: { id: { in: ids } } });
    const versions = Object.fromEntries(refreshed.map((row) => [row.id, row.updatedAt.toISOString()]));
    await Promise.all([finalizeReviewedSignals(date, ids, versions), finalizeReviewedSignals(date, ids, versions)]);
    expect(await finalizeReviewedSignals(date, ids, versions)).toBe(0);
    expect(await prisma.auditLog.count({ where: { entityId: { in: ids }, action: "finalize" } })).toBe(2);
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
