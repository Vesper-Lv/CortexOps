import type { Prisma } from "@prisma/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { rankEngineeringPracticeItems } from "@/server/services/poolRanking";

const date = "2001-07-04";
let runId = "";
const goal = "复现最小场景并记录结果";
const practiceJson = (fields = {}) => JSON.stringify({ practice_suggestion: goal, ...fields });

beforeEach(async () => {
  if (process.env.DATABASE_URL !== "file:/private/tmp/cortexops-dashboard-baseline.db") throw new Error("Isolated temporary database required");
  runId = (await prisma.importRun.create({ data: {} })).id;
});

afterEach(async () => {
  if (!runId) return;
  const candidates = await prisma.candidate.findMany({ where: { importRunId: runId }, select: { id: true } });
  const signals = await prisma.signal.findMany({ where: { importRunId: runId }, select: { id: true } });
  await prisma.task.deleteMany({
    where: { OR: [{ linkedCandidateId: { in: candidates.map(({ id }) => id) } }, { linkedSignalId: { in: signals.map(({ id }) => id) } }] }
  });
  await prisma.candidate.deleteMany({ where: { importRunId: runId } });
  await prisma.signal.deleteMany({ where: { importRunId: runId } });
  await prisma.importRun.delete({ where: { id: runId } });
  runId = "";
});

function candidate(name: string, overrides: Partial<Prisma.CandidateUncheckedCreateInput> = {}) {
  return prisma.candidate.create({ data: {
    title: name, recordKey: `ranking:${runId}:${name}`, poolName: "engineering",
    date, practiceFit: "high", rawJson: practiceJson(), reason: "作为知识补缺或趋势观察项保留。",
    originalUrl: "https://github.com/workbench/demo", sourceFile: "ranking.jsonl", sourceLine: 1, importRunId: runId,
    ...overrides
  } });
}

it("ranks high and medium engineering aliases and leaves slots empty when the other items are ineligible", async () => {
  const high = await candidate("high", { poolName: "demo-replication", rawJson: practiceJson({ decision_confidence: 0.9, display_summary: "来源事实" }) });
  const medium = await candidate("medium", { poolName: "product", finalPool: "engineering_learning", practiceFit: "medium" });
  await candidate("paper", { originalUrl: "https://arxiv.org/abs/1234" });
  await candidate("paper metadata", { rawJson: practiceJson({ source_type: "paper" }) });
  await candidate("low", { practiceFit: "low" });

  const ranked = await rankEngineeringPracticeItems(date);
  expect(ranked.map(({ id }) => id)).toEqual([high.id, medium.id]);
  expect(ranked[0]).toMatchObject({ suggestion: goal, summary: "来源事实", sourceDate: date });
  expect(ranked[0]?.rationale).toContain("练习适配度高");
});

it("uses the report date for freshness and excludes later capture or publication dates in Shanghai", async () => {
  const older = await candidate("older", { date: "2001-06-01", rawJson: practiceJson({ decision_confidence: 0.9 }) });
  const recent = await candidate("recent", { rawJson: practiceJson({ decision_confidence: 0.5 }) });
  await candidate("future capture", { date: "2001-07-05" });
  await candidate("future publication", { publishedAt: "2001-07-04T16:00:00Z" });
  await candidate("undated", { date: null });
  expect((await rankEngineeringPracticeItems(date)).map(({ id }) => id)).toEqual([recent.id, older.id]);
});

it("honors archive, drop, reject and completed work while retaining active task associations", async () => {
  await candidate("archived pool", { finalPool: "archive", humanStatus: "changed" });
  await candidate("dropped pool", { finalPool: "drop", humanStatus: "changed" });
  await candidate("moved to product", { finalPool: "product", humanStatus: "changed" });
  await candidate("rejected", { humanStatus: "rejected" });
  await candidate("done candidate", { status: "done" });
  const done = await candidate("done task");
  await prisma.task.create({ data: { title: done.title!, linkedCandidateId: done.id, status: "done" } });
  const signal = await prisma.signal.create({ data: {
    recordKey: `test:done:${runId}`, stream: "daily", date, rawJson: practiceJson(), sourceFile: "test", sourceLine: 1, importRunId: runId
  } });
  await candidate("done through signal", { recordKey: `signal-sync:${signal.recordKey}` });
  await prisma.task.create({ data: { title: "completed source task", linkedSignalId: signal.id, status: "done" } });
  const active = await candidate("active", { poolName: "knowledge-gap" });
  const task = await prisma.task.create({ data: { title: active.title!, linkedCandidateId: active.id, status: "in_progress" } });
  expect(await rankEngineeringPracticeItems(date)).toMatchObject([{ id: active.id, taskId: task.id }]);
});
