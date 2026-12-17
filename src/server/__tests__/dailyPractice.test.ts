import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { getDailyPractice, updateDailyPractice } from "@/server/services/dailyPractice";
import { promoteCandidateToTask, promoteSignalToTask } from "@/server/services/tasks";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { updateDailyPracticeAction } from "@/server/actions/dailyPracticeActions";

const date = "2002-07-04";
const nextDate = "2002-07-05";
const sourceDate = "2002-07-02";
let runId = "";
let reportDates: string[] = [];

beforeEach(async () => {
  if (process.env.DATABASE_URL !== "file:/private/tmp/cortexops-dashboard-baseline.db") throw new Error("Isolated temporary database required");
  runId = (await prisma.importRun.create({ data: {} })).id;
  reportDates = [];
  for (const day of [date, nextDate]) {
    await prisma.dailyReport.create({ data: { date: day, sourceFile: "practice-test.md", fivePartJson: "[]", practicesJson: "[]" } });
    reportDates.push(day);
  }
});

afterEach(async () => {
  if (!runId) return;
  const candidates = await prisma.candidate.findMany({ where: { importRunId: runId }, select: { id: true } });
  const ids = candidates.map(({ id }) => id);
  const signals = await prisma.signal.findMany({ where: { importRunId: runId }, select: { id: true } });
  await prisma.auditLog.deleteMany({
    where: { OR: [
      { entityType: "daily_practice", entityId: { in: reportDates } },
      { entityType: "candidate", entityId: { in: ids } },
      { entityType: "signal", entityId: { in: signals.map(({ id }) => id) } }
    ] }
  });
  await prisma.task.deleteMany({
    where: { OR: [{ linkedCandidateId: { in: ids } }, { linkedSignalId: { in: signals.map(({ id }) => id) } }] }
  });
  await prisma.candidate.deleteMany({ where: { importRunId: runId } });
  await prisma.signal.deleteMany({ where: { importRunId: runId } });
  await prisma.dailyReport.deleteMany({ where: { date: { in: reportDates } } });
  await prisma.importRun.delete({ where: { id: runId } });
  runId = "";
});

async function setup(name: string, humanStatus = "pending", recordKey = `test:practice:${runId}:${name}`) {
  const row = await prisma.candidate.create({ data: {
    recordKey, title: name, date: sourceDate, poolName: "demo-replication", humanStatus, practiceFit: "high",
    rawJson: "{}", reason: "录制并检查一个最小复现", sourceFile: "test.jsonl", sourceLine: 1, importRunId: runId
  } });
  return { candidateId: row.id, version: row.updatedAt.toISOString() };
}

it("persists preview changes and skip across reads without creating tasks or confirming classification", async () => {
  const first = await setup("first");
  const replacement = await setup("replacement");
  expect((await getDailyPractice(date)).entry).toBeNull();
  const draft = await updateDailyPracticeAction(date, null, { type: "draft", selection: first });
  const replaced = await updateDailyPracticeAction(date, draft.revision, { type: "draft", selection: replacement });
  expect((await getDailyPractice(date)).entry?.decision).toMatchObject({ status: "draft", choice: { id: replacement.candidateId } });
  await expect(updateDailyPractice(date, draft.revision, { type: "confirm", selection: first })).rejects.toThrow("已更新");

  const skipped = await updateDailyPractice(date, replaced.revision, { type: "skip" });
  expect((await getDailyPractice(date)).entry?.decision).toEqual({ status: "skipped" });
  expect(await updateDailyPractice(date, replaced.revision, { type: "skip" })).toEqual(skipped);
  await expect(updateDailyPractice(date, skipped.revision, { type: "confirm", selection: replacement })).rejects.toThrow("先将");
  await updateDailyPractice(date, skipped.revision, { type: "draft", selection: first });
  expect((await getDailyPractice(nextDate)).entry).toBeNull();
  expect(await prisma.task.count({ where: { linkedCandidateId: { in: [first.candidateId, replacement.candidateId] } } })).toBe(0);
  expect(await prisma.candidate.count({ where: { importRunId: runId, humanStatus: "pending" } })).toBe(2);
});

it("atomically triages, schedules and reloads one task under simultaneous and repeated confirmation", async () => {
  const selection = await setup("new practice");
  const draft = await updateDailyPractice(date, null, { type: "draft", selection });
  const confirm = () => updateDailyPracticeAction(date, draft.revision, { type: "confirm", selection });
  const [first, duplicate] = await Promise.all([confirm(), confirm()]);
  expect(duplicate).toMatchObject(first);
  expect(await confirm()).toMatchObject(first);
  expect(await prisma.candidate.findUnique({ where: { id: selection.candidateId } }))
    .toMatchObject({ date: sourceDate, humanStatus: "confirmed", finalPool: "demo-replication" });
  const tasks = await prisma.task.findMany({ where: { linkedCandidateId: selection.candidateId } });
  expect(tasks).toMatchObject([{ status: "today", linkedReportId: date, description: "录制并检查一个最小复现" }]);
  expect(await getDailyPractice(date)).toMatchObject({
    entry: { decision: { status: "confirmed", taskId: tasks[0]?.id, choice: { sourceDate } } },
    task: { id: tasks[0]?.id, title: "new practice" }
  });
  expect(await prisma.auditLog.count({ where: { entityType: "daily_practice", entityId: date, action: "confirmed" } })).toBe(1);
  expect(await prisma.auditLog.count({ where: { entityType: "candidate", entityId: selection.candidateId, action: "confirm" } })).toBe(1);
});

it("reuses a linked signal task with its original date, description and progress", async () => {
  const signal = await prisma.signal.create({ data: {
    recordKey: `test:practice-signal:${runId}`, stream: "daily", date: sourceDate, rawJson: "{}",
    humanStatus: "pending", readingPackStatus: "selected", sourceFile: "test", sourceLine: 1, importRunId: runId
  } });
  const selection = await setup("linked work", "pending", `signal-sync:${signal.recordKey}`);
  const existing = await prisma.task.create({ data: {
    title: "existing title", description: "work so far", linkedSignalId: signal.id, linkedReportId: sourceDate, status: "in_progress"
  } });
  const result = await updateDailyPractice(date, null, { type: "confirm", selection });
  expect(result.decision).toMatchObject({ status: "confirmed", taskId: existing.id });
  expect(await prisma.task.findUnique({ where: { id: existing.id } })).toEqual(existing);
  expect(await prisma.task.count({ where: { linkedCandidateId: selection.candidateId } })).toBe(0);
  expect(await prisma.signal.findUnique({ where: { id: signal.id } })).toEqual(signal);
});

it("shares one task across report dates and the existing promotion entry point", async () => {
  const selection = await setup("shared work", "confirmed");
  const [first, second, promoted] = await Promise.all([
    updateDailyPractice(date, null, { type: "confirm", selection }),
    updateDailyPractice(nextDate, null, { type: "confirm", selection }),
    promoteCandidateToTask(selection.candidateId)
  ]);
  expect(first.decision).toMatchObject({ status: "confirmed", taskId: promoted });
  expect(second.decision).toMatchObject({ status: "confirmed", taskId: promoted });
  expect(await prisma.task.count({ where: { linkedCandidateId: selection.candidateId } })).toBe(1);
});

it("keeps the draft and prevents task creation if a human archives the candidate before confirmation", async () => {
  const selection = await setup("overridden");
  const draft = await updateDailyPractice(date, null, { type: "draft", selection });
  await prisma.candidate.update({ where: { id: selection.candidateId }, data: { finalPool: "archive", humanStatus: "changed" } });
  await expect(updateDailyPractice(date, draft.revision, { type: "confirm", selection })).rejects.toThrow("不再适合");
  expect((await getDailyPractice(date)).entry?.decision).toEqual(draft.decision);
  expect(await prisma.task.count({ where: { linkedCandidateId: selection.candidateId } })).toBe(0);
});

it("allows a single choice to win simultaneous confirmations for the same report", async () => {
  const first = await setup("first confirmation");
  const second = await setup("second confirmation");
  const results = await Promise.allSettled([
    updateDailyPractice(date, null, { type: "confirm", selection: first }),
    updateDailyPractice(date, null, { type: "confirm", selection: second })
  ]);
  expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await prisma.task.count({ where: { linkedCandidateId: { in: [first.candidateId, second.candidateId] } } })).toBe(1);
});

it("retains the confirmed association after completion and excludes it on a later date", async () => {
  const selection = await setup("completed practice");
  const { decision } = await updateDailyPractice(date, null, { type: "confirm", selection });
  if (decision.status !== "confirmed") throw new Error("expected confirmation");
  await prisma.task.update({ where: { id: decision.taskId }, data: { status: "done" } });

  expect((await getDailyPractice(date)).task?.id).toBe(decision.taskId);
  expect((await getDailyPractice(nextDate)).candidates.map(({ id }) => id)).not.toContain(selection.candidateId);
  await expect(updateDailyPractice(nextDate, null, { type: "confirm", selection })).rejects.toThrow("不再适合");
});

it("coordinates with historical signal promotion for the same linked source", async () => {
  const signal = await prisma.signal.create({ data: {
    recordKey: `test:practice-race:${runId}`, stream: "daily", date: sourceDate, rawJson: "{}",
    humanStatus: "confirmed", sourceFile: "test", sourceLine: 1, importRunId: runId
  } });
  const selection = await setup("shared source", "confirmed", `signal-sync:${signal.recordKey}`);
  const [{ decision }, promoted] = await Promise.all([
    updateDailyPractice(date, null, { type: "confirm", selection }),
    promoteSignalToTask(signal.id)
  ]);
  expect(decision).toMatchObject({ status: "confirmed", taskId: promoted });
  expect(await prisma.task.count({ where: { linkedSignalId: signal.id } })).toBe(1);
});
