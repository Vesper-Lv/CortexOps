import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { parseJsonlContent } from "@/server/importers/jsonlParser";
import { parseDailyReportMarkdown } from "@/server/importers/dailyReportParser";
import { createSignalRepository } from "@/server/importers/prismaSignalRepository";
import { mapToCandidate, mapToSignal } from "@/server/importers/recordMapper";
import DailyReportDetailPage from "@/app/library/reports/[date]/page";
import { completeHistoricalTask, createHistoricalTask } from "@/server/actions/retrospectiveActions";
import { moveCandidatePool } from "@/server/services/candidatePools";
import { getEligiblePracticeCandidate } from "@/server/services/poolRanking";
import { finalizeSignal } from "@/server/services/review";
import { LegacyPractice } from "@/components/dashboard/legacy-practice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { getDailyPractice, updateDailyPractice } from "@/server/services/dailyPractice";
import { promoteCandidateToTask, promoteSignalToTask, practiceTaskMarker } from "@/server/services/tasks";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { updateDailyPracticeAction } from "@/server/actions/dailyPracticeActions";

const date = "2002-07-04";
const nextDate = "2002-07-05";
const sourceDate = "2002-07-02";
let runId = "";
let reportDates: string[] = [];
let legacyTaskId: string | undefined;
const goal = "录制并检查一个最小复现";
const suggestionJson = JSON.stringify({ practice_suggestion: goal });

beforeEach(async () => {
  if (process.env.DATABASE_URL !== "file:/private/tmp/cortexops-dashboard-baseline.db") throw new Error("Isolated temporary database required");
  runId = (await prisma.importRun.create({ data: {} })).id;
  reportDates = [];
  legacyTaskId = undefined;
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
  const taskScope = { OR: [{ linkedCandidateId: { in: ids } }, { linkedSignalId: { in: signals.map(({ id }) => id) } }] };
  const tasks = await prisma.task.findMany({ where: taskScope, select: { id: true } });
  await prisma.auditLog.deleteMany({
    where: { OR: [
      { entityType: "task", entityId: { in: tasks.map(({ id }) => id) } },
      { entityType: "daily_practice", entityId: { in: reportDates } },
      { entityType: "candidate", entityId: { in: ids } },
      { entityType: "signal", entityId: { in: signals.map(({ id }) => id) } }
    ] }
  });
  await prisma.task.deleteMany({ where: taskScope });
  await prisma.candidate.deleteMany({ where: { importRunId: runId } });
  await prisma.signal.deleteMany({ where: { importRunId: runId } });
  if (legacyTaskId) await prisma.task.delete({ where: { id: legacyTaskId } });
  await prisma.dailySession.deleteMany({ where: { date: { in: reportDates } } });
  await prisma.dailyReport.deleteMany({ where: { date: { in: reportDates } } });
  await prisma.importRun.delete({ where: { id: runId } });
  runId = "";
});

async function setup(name: string, humanStatus = "pending", recordKey = `test:practice:${runId}:${name}`) {
  const row = await prisma.candidate.create({ data: {
    recordKey, title: name, date: sourceDate, poolName: "demo-replication", humanStatus, practiceFit: "high",
    rawJson: suggestionJson, reason: "保留为工程观察项", sourceFile: "test.jsonl", sourceLine: 1, importRunId: runId
  } });
  return selectionFor(row.id);
}

async function selectionFor(candidateId: string, day = date) {
  const candidate = (await getDailyPractice(day)).candidates.find(({ id }) => id === candidateId);
  if (!candidate) throw new Error("expected eligible practice candidate");
  return { candidateId, version: candidate.version };
}

it("persists preview changes and skip across reads without creating tasks or confirming classification", async () => {
  const first = await setup("first");
  const replacement = await setup("replacement");
  expect((await getDailyPractice(date)).entry).toBeNull();
  const draft = await updateDailyPractice(date, null, { type: "draft", selection: first });
  const replaced = await updateDailyPractice(date, draft.revision, { type: "draft", selection: replacement });
  expect((await getDailyPractice(date)).entry?.decision).toMatchObject({ status: "draft", choice: { id: replacement.candidateId } });
  await expect(updateDailyPractice(date, draft.revision, { type: "confirm", selection: first })).rejects.toThrow("已更新");

  expect(await updateDailyPracticeAction(date, draft.revision, { type: "confirm", selection: first })).toEqual({
    ok: false, code: "conflict", message: "练习选择已更新，请刷新页面后重新确认。"
  });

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
  expect(first).toMatchObject({ ok: true, entry: { decision: { status: "confirmed" } } });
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
    recordKey: `test:practice-signal:${runId}`, stream: "daily", date: sourceDate, rawJson: suggestionJson,
    humanStatus: "pending", readingPackStatus: "selected", sourceFile: "test", sourceLine: 1, importRunId: runId
  } });
  const initial = await setup("linked work", "pending", `signal-sync:${signal.recordKey}`);
  const existing = await prisma.task.create({ data: {
    title: "existing title", description: "work so far", linkedSignalId: signal.id, linkedReportId: sourceDate, status: "in_progress"
  } });
  const selection = await selectionFor(initial.candidateId);
  const result = await updateDailyPractice(date, null, { type: "confirm", selection });
  expect(result.decision).toMatchObject({ status: "confirmed", taskId: existing.id, choice: { suggestion: goal } });
  expect(await prisma.task.findUnique({ where: { id: existing.id } })).toEqual(existing);
  expect(await prisma.task.count({ where: { linkedCandidateId: selection.candidateId } })).toBe(0);
  expect(await prisma.signal.findUnique({ where: { id: signal.id } })).toEqual(signal);
});

it("shares one task across report dates and the existing promotion entry point", async () => {
  const selection = await setup("shared work", "confirmed");
  const [first, promoted] = await Promise.allSettled([
    updateDailyPractice(date, null, { type: "confirm", selection }),
    promoteCandidateToTask(selection.candidateId)
  ]);
  if (promoted.status !== "fulfilled") throw promoted.reason;
  const reviewed = await selectionFor(selection.candidateId, nextDate);
  const second = await updateDailyPractice(nextDate, null, { type: "confirm", selection: reviewed });
  if (first.status === "fulfilled") {
    expect(first.value.decision).toMatchObject({ status: "confirmed", taskId: promoted.value });
  } else {
    expect(first.reason).toMatchObject({ code: "candidate_changed" });
  }
  expect(second.decision).toMatchObject({ status: "confirmed", taskId: promoted.value });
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
    recordKey: `test:practice-race:${runId}`, stream: "daily", date: sourceDate, rawJson: suggestionJson,
    humanStatus: "confirmed", sourceFile: "test", sourceLine: 1, importRunId: runId
  } });
  const selection = await setup("shared source", "confirmed", `signal-sync:${signal.recordKey}`);
  const [confirmed, promoted] = await Promise.allSettled([
    updateDailyPractice(date, null, { type: "confirm", selection }),
    promoteSignalToTask(signal.id)
  ]);
  if (promoted.status !== "fulfilled") throw promoted.reason;
  const result = confirmed.status === "fulfilled" ? confirmed.value
    : await updateDailyPractice(date, null, { type: "confirm", selection: await selectionFor(selection.candidateId) });
  expect(result.decision).toMatchObject({ status: "confirmed", taskId: promoted.value });
  expect(await prisma.task.count({ where: { linkedSignalId: signal.id } })).toBe(1);
});

// Original goal fields from historical Daily Practice row 2026-07-04-practice.
const formalPractice = {
  id: "2026-07-04-practice",
  date: "2026-07-04",
  title: "正式练习：agent session 审计面板 + 成本护栏 mini spec",
  source_name: "Daily Practice",
  original_url: "https://github.blog/changelog/2026-07-02-copilot-agent-session-streaming-is-now-in-public-preview/",
  discovery_summary: "30-45 分钟练习：设计个人 agent run 审计面板和成本护栏字段。",
  display_summary: "30-45 分钟练习：设计个人 agent run 审计面板，覆盖 prompts/responses/tool calls、运行状态、费用/credit、权限、人工介入点和验收状态。",
  next_proof_action: "写出字段表、状态流和验收条件",
  reason: "能沉淀为面试可讲的 2B agent 工作台设计证据。",
  practice_fit: "high",
  final_pool: "personal_work",
  status: "scheduled",
  human_status: "pending"
};

it.each([
  ["formal display summary", {}, formalPractice.display_summary],
  ["formal discovery summary", { display_summary: " " }, formalPractice.discovery_summary],
  ["explicit proof action", { source_name: "daily practice" }, formalPractice.next_proof_action]
] as const)("uses the exact historical goal from %s", async (_label, overrides, expected) => {
  const sourceFile = "pools/personal-work.jsonl";
  const value = { ...formalPractice, ...overrides };
  const [line] = parseJsonlContent(JSON.stringify(value)).parsed;
  const row = await prisma.candidate.create({ data: { ...mapToCandidate(line!, { poolName: "personal-work", sourceFile }), importRunId: runId } });
  const day = value.date;
  await prisma.dailyReport.create({ data: { date: day, sourceFile, fivePartJson: "[]", practicesJson: "[]" } });
  reportDates.push(day);
  const result = await updateDailyPractice(day, null, { type: "confirm", selection: await selectionFor(row.id, day) });
  expect(result.decision).toMatchObject({ status: "confirmed", choice: { suggestion: expected } });
  expect(await prisma.task.findFirst({ where: { linkedCandidateId: row.id } })).toMatchObject({ description: expected });
});

it("keeps a tracked routing-only high-fit candidate as a replacement and snapshots the pending goal", async () => {
  const sourceFile = "pools/demo-replication.jsonl";
  const [line] = parseJsonlContent(await readFile(sourceFile, "utf8")).parsed;
  const input = mapToCandidate(line!, { poolName: "demo-replication", sourceFile });
  expect(input).toMatchObject({ recordKey: "demo-replication:2026-07-02-03", practiceFit: "high", reason: expect.any(String) });
  const row = await prisma.candidate.create({ data: { ...input, importRunId: runId } });
  const day = "2026-07-02";
  await prisma.dailyReport.create({ data: { date: day, sourceFile, fivePartJson: "[]", practicesJson: "[]" } });
  reportDates.push(day);
  const initial = await setup("initial choice");
  const draft = await updateDailyPractice(day, null, { type: "draft", selection: initial });
  const selection = await selectionFor(row.id, day);
  const replacement = await updateDailyPractice(day, draft.revision, { type: "draft", selection });
  await prisma.candidate.update({ where: { id: row.id }, data: { aihotSummary: "更新后的来源摘要" } });
  await expect(updateDailyPractice(day, replacement.revision, { type: "confirm", selection })).rejects.toMatchObject({ code: "candidate_changed" });
  const reviewed = await selectionFor(row.id, day);
  const result = await updateDailyPractice(day, replacement.revision, { type: "confirm", selection: reviewed });
  const task = await prisma.task.findFirstOrThrow({ where: { linkedCandidateId: row.id } });
  expect(task.description).toBe([
    "练习目标待补充",
    `来源标题 · ${input.title}`,
    `来源链接 · ${input.originalUrl}`,
    `来源日期 · ${day}`,
    `推荐与分池依据 · 工程池条目，练习适配度高。 ${input.reason}`
  ].join("\n"));
  await prisma.candidate.update({ where: { id: row.id }, data: { reason: "确认后的变更" } });
  expect((await getDailyPractice(day)).entry?.decision).toEqual(result.decision);
  expect(result.decision).toMatchObject({
    status: "confirmed", taskId: task.id,
    choice: {
      title: input.title, url: input.originalUrl, sourceDate: day, summary: "更新后的来源摘要",
      suggestion: null, rationale: expect.stringContaining(input.reason!)
    }
  });
});

async function importVideoUse() {
  const sourceFile = "state/daily/2026-07-02-links.jsonl";
  const poolFile = "pools/demo-replication.jsonl";
  const dailyLine = parseJsonlContent(await readFile(sourceFile, "utf8")).parsed[2]!;
  const poolLine = parseJsonlContent(await readFile(poolFile, "utf8")).parsed[0]!;
  const signalInput = mapToSignal(dailyLine, { stream: "daily", sourceFile });
  const poolInput = mapToCandidate(poolLine, { poolName: "demo-replication", sourceFile: poolFile });
  expect(signalInput.recordKey).toBe("daily:2026-07-02-03");
  expect(poolInput.recordKey).toBe("demo-replication:2026-07-02-03");
  const repo = createSignalRepository(prisma);
  await repo.upsertSignal({ ...signalInput, importRunId: runId });
  await repo.upsertCandidate({ ...poolInput, importRunId: runId });
  const candidate = await prisma.candidate.findUniqueOrThrow({ where: { recordKey: poolInput.recordKey } });
  const signal = await prisma.signal.findUniqueOrThrow({ where: { recordKey: signalInput.recordKey } });
  const day = "2026-07-02";
  await prisma.dailyReport.create({ data: { date: day, sourceFile, fivePartJson: "[]", practicesJson: "[]" } });
  reportDates.push(day);
  return { candidate, signal, signalInput, poolInput, repo, day };
}

it.each(["archive", "drop"])("applies a human %s of imported video-use to the synced recommendation and both promotions", async (pool) => {
  const { candidate, signal, poolInput, day } = await importVideoUse();
  await finalizeSignal(signal.id);
  const synced = await prisma.candidate.findUniqueOrThrow({ where: { recordKey: `signal-sync:${signal.recordKey}` } });
  const otherDay = await prisma.candidate.create({ data: {
    ...poolInput, date: "2026-07-01", publishedAt: null, rawJson: "{}", recordKey: "older-video-use", humanStatus: "confirmed", importRunId: runId
  } });
  const ids = [candidate.id, synced.id];
  const recommendations = (await getDailyPractice(day)).candidates;
  expect(recommendations.filter(({ id }) => ids.includes(id)).map(({ id }) => id)).toEqual([synced.id]);

  const importedChoice = await getEligiblePracticeCandidate(candidate.id, day, prisma);
  if (!importedChoice) throw new Error("expected imported variant to be eligible");
  const draft = await updateDailyPractice(day, null, { type: "draft", selection: { candidateId: candidate.id, version: importedChoice.version } });
  expect((await getDailyPractice(day)).candidates.filter(({ id }) => ids.includes(id)).map(({ id }) => id)).toEqual([candidate.id]);

  const previous = recommendations.find(({ id }) => id === synced.id)!;
  await prisma.candidate.update({ where: { id: candidate.id }, data: { reason: "同源候选已更新" } });
  const selection = await getEligiblePracticeCandidate(synced.id, day, prisma);
  expect(selection?.version).not.toBe(previous.version);
  const reviewed = { candidateId: synced.id, version: selection!.version };
  const replacement = await updateDailyPractice(day, draft.revision, { type: "draft", selection: reviewed });
  await moveCandidatePool(candidate.id, pool);

  const ranked = (await getDailyPractice(day)).candidates;
  expect(ranked.filter(({ id }) => ids.includes(id))).toEqual([]);
  expect(ranked.some(({ id }) => id === otherDay.id)).toBe(true);
  expect(await getEligiblePracticeCandidate(candidate.id, day, prisma)).toBeUndefined();
  expect(await getEligiblePracticeCandidate(synced.id, day, prisma)).toBeUndefined();
  expect(await updateDailyPracticeAction(day, replacement.revision, { type: "confirm", selection: reviewed }))
    .toMatchObject({ ok: false, code: "candidate_changed" });
  await expect(promoteCandidateToTask(synced.id)).rejects.toThrow(/archived or dropped/);
  await expect(promoteSignalToTask(signal.id)).rejects.toThrow(/archived or dropped/);
  expect(await prisma.task.count({ where: { OR: [{ linkedSignalId: signal.id }, { linkedCandidateId: { in: ids } }] } })).toBe(0);
  expect(await prisma.candidate.findUnique({ where: { id: synced.id } })).toEqual(synced);
  expect(await prisma.candidate.findUnique({ where: { id: otherDay.id } })).toEqual(otherDay);
});

it("keeps a human-retained source eligible despite automatic archive and ignores conflicting same-date keys", async () => {
  const { candidate, signal, poolInput } = await importVideoUse();
  await prisma.signal.update({ where: { id: signal.id }, data: {
    finalPool: "archive", status: "archived", rawJson: JSON.stringify({ final_pool: "archive", status: "archived" })
  } });
  await prisma.candidate.update({ where: { id: candidate.id }, data: { humanStatus: "changed" } });
  await prisma.candidate.create({ data: {
    ...poolInput, recordKey: "archive:auto-video-use", poolName: "archive", finalPool: "archive", status: "archived", importRunId: runId
  } });
  await prisma.candidate.create({ data: {
    ...poolInput, recordKey: "archive:conflicting-video-use", canonicalKey: "example.com/other-source",
    poolName: "archive", finalPool: "archive", status: "archived", humanStatus: "changed", importRunId: runId
  } });
  const day = signal.date!;
  expect(await selectionFor(candidate.id, day)).toBeDefined();
  const taskId = await promoteCandidateToTask(candidate.id);
  expect(await prisma.task.findUnique({ where: { id: taskId } })).toMatchObject({ linkedCandidateId: candidate.id, linkedSignalId: signal.id });
});

it("shares the real imported July 2 pool/daily identity, honors archived and completed source work, and leaves other occurrences alone", async () => {
  const { candidate, signal, signalInput, poolInput, repo, day } = await importVideoUse();
  const gapFile = "pools/knowledge-gap.jsonl";
  const gapLine = parseJsonlContent(await readFile(gapFile, "utf8")).parsed[3]!;
  const gap = mapToCandidate(gapLine, { poolName: "knowledge-gap", sourceFile: gapFile });
  await repo.upsertCandidate({ ...gap, importRunId: runId });
  const gapRow = await prisma.candidate.findUniqueOrThrow({ where: { recordKey: gap.recordKey } });
  expect((await getDailyPractice(day)).candidates.find(({ id }) => id === gapRow.id)).toMatchObject({
    suggestion: null, rationale: expect.stringContaining("作为知识补缺或趋势观察项保留。")
  });
  const initial = await selectionFor(candidate.id, day);
  const otherDay = await prisma.signal.create({ data: {
    ...signalInput, date: "2026-07-01", externalId: "2026-07-01-03", recordKey: "daily:2026-07-01-03",
    status: "archived", importRunId: runId
  } });
  const memory = await prisma.signal.create({ data: { ...signalInput, stream: "memory", recordKey: "memory:2026-07-02-03", status: "archived", importRunId: runId } });
  expect(await selectionFor(candidate.id, day)).toEqual(initial);

  await prisma.signal.update({ where: { id: signal.id }, data: { finalPool: "archive", humanStatus: "changed" } });
  await repo.upsertSignal({ ...signalInput, importRunId: runId });
  await expect(updateDailyPractice(day, null, { type: "confirm", selection: initial })).rejects.toMatchObject({ code: "candidate_changed" });
  expect((await getDailyPractice(day)).candidates.map(({ id }) => id)).not.toContain(candidate.id);

  await prisma.signal.update({ where: { id: signal.id }, data: { finalPool: "demo_replication", humanStatus: "confirmed" } });
  const legacyTask = await prisma.task.create({ data: { title: "Previously promoted from Pools", linkedCandidateId: candidate.id } });
  expect(await promoteSignalToTask(signal.id)).toBe(legacyTask.id);
  await prisma.task.update({ where: { id: legacyTask.id }, data: { linkedCandidateId: null, linkedSignalId: signal.id, status: "done" } });
  await repo.upsertCandidate({ ...poolInput, importRunId: runId });
  expect((await getDailyPractice(day)).candidates.map(({ id }) => id)).not.toContain(candidate.id);
  await prisma.candidate.update({ where: { id: candidate.id }, data: { humanStatus: "confirmed" } });
  expect(await promoteCandidateToTask(candidate.id)).toBe(legacyTask.id);
  expect(await prisma.task.count({ where: { OR: [{ linkedCandidateId: candidate.id }, { linkedSignalId: signal.id }] } })).toBe(1);
  await prisma.task.update({ where: { id: legacyTask.id }, data: { status: "in_progress" } });
  const originalTask = await prisma.task.findUniqueOrThrow({ where: { id: legacyTask.id } });
  const reviewed = await selectionFor(candidate.id, day);
  const confirmed = await updateDailyPractice(day, null, { type: "confirm", selection: reviewed });
  expect(confirmed.decision).toMatchObject({ status: "confirmed", taskId: legacyTask.id });
  expect(await prisma.task.findUnique({ where: { id: legacyTask.id } })).toEqual(originalTask);
  expect(await prisma.signal.findUnique({ where: { id: otherDay.id } })).toEqual(otherDay);
  expect(await prisma.signal.findUnique({ where: { id: memory.id } })).toEqual(memory);
});

it("sends a stale create-versus-reuse error, then confirms the goal after review", async () => {
  const stale = await setup("task appeared", "confirmed");
  const existingId = await promoteCandidateToTask(stale.candidateId);
  const original = await prisma.task.findUniqueOrThrow({ where: { id: existingId } });
  const error = { ok: false, code: "candidate_changed", message: "候选已更新或不再适合练习，请刷新页面查看。" };
  expect(await updateDailyPracticeAction(date, null, { type: "confirm", selection: stale })).toEqual(error);
  expect((await getDailyPractice(date)).entry).toBeNull();
  expect(await prisma.task.findUnique({ where: { id: existingId } })).toEqual(original);
  const reviewed = await selectionFor(stale.candidateId);

  await prisma.task.update({ where: { id: existingId }, data: { linkedReportId: nextDate } });
  expect(await updateDailyPracticeAction(date, null, { type: "confirm", selection: reviewed })).toEqual(error);
  const updated = await selectionFor(stale.candidateId);
  expect(await updateDailyPracticeAction(date, null, { type: "confirm", selection: updated })).toMatchObject({
    ok: true, entry: { decision: { taskId: existingId } }
  });
  expect(await prisma.task.findUnique({ where: { id: existingId } })).toMatchObject({
    description: original.description, linkedReportId: nextDate, status: original.status
  });
});

it("restores the confirmed legacy option and marker-only association from the real report shape", async () => {
  const report = parseDailyReportMarkdown(await readFile("state/daily/2026-07-02-report.md", "utf8"));
  const option = report.practices[2]!;
  expect(option.title).toContain("ghealth");
  await prisma.dailyReport.update({ where: { date }, data: { practicesJson: JSON.stringify(report.practices) } });
  await prisma.dailySession.create({ data: { date, selectedPracticeIndex: option.index } });
  const task = await prisma.task.create({ data: {
    origin: "practice", title: option.title, description: `${practiceTaskMarker(date, option.index)}\n${option.body}`
  } });
  legacyTaskId = task.id;
  const restored = await getDailyPractice(date);
  expect(restored).toMatchObject({ available: false, candidates: [], entry: null, legacy: { taskId: task.id, suggestion: option.body } });
  if (!restored.legacy) throw new Error("expected historical confirmation");
  const html = renderToStaticMarkup(LegacyPractice({ practice: restored.legacy }));
  expect(html).toContain("历史练习已确认");
  expect(html).toContain(`/dashboard/tasks#task-${task.id}`);
  expect(await updateDailyPracticeAction(date, null, { type: "skip" })).toMatchObject({ ok: false, code: "confirmed" });
  expect(await prisma.task.findUnique({ where: { id: task.id } })).toEqual(task);

  await prisma.dailyReport.update({ where: { date }, data: { practicesJson: "[]" } });
  expect((await getDailyPractice(date)).legacy).toMatchObject({ taskId: task.id, suggestion: option.body });
});

it("requires a report or daily rows for both preview and edits", async () => {
  const selection = await setup("practice for an available date only");
  const absent = "2002-07-06";
  expect(await getDailyPractice(absent)).toMatchObject({ available: false, candidates: [], entry: null });
  expect(await updateDailyPracticeAction(absent, null, { type: "confirm", selection })).toMatchObject({ ok: false, code: "unavailable" });

  reportDates.push(absent);
  await prisma.signal.create({ data: {
    recordKey: "daily:practice-only-test", date: absent, stream: "daily", rawJson: "{}", sourceFile: "test", sourceLine: 1, importRunId: runId
  } });
  expect(await getDailyPractice(absent)).toMatchObject({ available: true, candidates: [{ id: selection.candidateId }] });
  const skipped = await updateDailyPractice(absent, null, { type: "skip" });
  await prisma.signal.delete({ where: { recordKey: "daily:practice-only-test" } });
  expect(await getDailyPractice(absent)).toMatchObject({ available: false, candidates: [] });
  expect(await updateDailyPracticeAction(absent, skipped.revision, { type: "draft", selection })).toMatchObject({ ok: false, code: "unavailable" });
});

it("rejects an otherwise eligible linked Signal update before creating or classifying", async () => {
  const signal = await prisma.signal.create({ data: {
    recordKey: "daily:changed-practice-source", stream: "daily", date: sourceDate, rawJson: suggestionJson,
    humanStatus: "pending", finalPool: "demo_replication", sourceFile: "test", sourceLine: 1, importRunId: runId
  } });
  const selection = await setup("signal state changed", "pending", `signal-sync:${signal.recordKey}`);
  await prisma.signal.update({ where: { id: signal.id }, data: { humanStatus: "confirmed" } });
  expect(await updateDailyPracticeAction(date, null, { type: "confirm", selection })).toMatchObject({ ok: false, code: "candidate_changed" });
  expect(await selectionFor(selection.candidateId)).not.toEqual(selection);
  expect(await prisma.candidate.findUnique({ where: { id: selection.candidateId } })).toMatchObject({ humanStatus: "pending" });
  expect(await prisma.task.count({ where: { linkedSignalId: signal.id } })).toBe(0);
});

it("does not attach a pool candidate to an ambiguous same-day canonical source", async () => {
  const canonicalKey = "github.com/test/ambiguous";
  for (const externalId of ["first-practice", "second-practice"]) {
    await prisma.signal.create({ data: {
      recordKey: `daily:${externalId}`, externalId, canonicalKey, stream: "daily", date: sourceDate, rawJson: "{}",
      status: "archived", sourceFile: "test", sourceLine: 1, importRunId: runId
    } });
  }
  const candidate = await prisma.candidate.create({ data: {
    recordKey: `demo-replication:${canonicalKey}`, canonicalKey, date: sourceDate,
    title: "Ambiguous source", poolName: "demo-replication", practiceFit: "high", rawJson: suggestionJson,
    sourceFile: "test", sourceLine: 1, importRunId: runId
  } });
  const selection = await selectionFor(candidate.id);
  const result = await updateDailyPractice(date, null, { type: "confirm", selection });
  expect(result.decision).toMatchObject({ status: "confirmed" });
  expect(await prisma.task.findFirst({ where: { linkedCandidateId: candidate.id } })).toMatchObject({ linkedSignalId: null });
});

it("lists and completes a candidate-only task promoted before the matching Library report was imported", async () => {
  const candidate = await prisma.candidate.create({ data: {
    recordKey: "demo-replication:library-legacy", date: sourceDate, externalId: "library-legacy", canonicalKey: "example.com/library-legacy",
    poolName: "demo-replication", title: "旧候选任务", reason: "保留原任务说明", humanStatus: "confirmed",
    rawJson: suggestionJson, sourceFile: "legacy-pools.jsonl", sourceLine: 1, importRunId: runId
  } });
  const taskId = await promoteCandidateToTask(candidate.id);
  const oldTask = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  expect(oldTask).toMatchObject({ linkedCandidateId: candidate.id, linkedSignalId: null, linkedReportId: null });
  const signal = await prisma.signal.create({ data: {
    recordKey: "daily:library-legacy", stream: "daily", date: sourceDate, externalId: candidate.externalId, canonicalKey: candidate.canonicalKey,
    title: candidate.title, humanStatus: "confirmed", rawJson: suggestionJson, sourceFile: "daily.jsonl", sourceLine: 1, importRunId: runId
  } });
  await prisma.dailyReport.create({ data: { date: sourceDate, sourceFile: "daily.md", fivePartJson: "[]", practicesJson: "[]" } });
  reportDates.push(sourceDate);
  const otherCandidate = await prisma.candidate.create({ data: {
    ...candidate, id: undefined, recordKey: "engineering:unrelated-legacy", date, title: "别日旧任务"
  } });
  const otherTask = await prisma.task.create({ data: { title: "别日旧任务", linkedCandidateId: otherCandidate.id } });

  expect(await createHistoricalTask(sourceDate, signal.id)).toBe(taskId);
  expect(await prisma.task.findMany({ where: { OR: [{ linkedCandidateId: candidate.id }, { linkedSignalId: signal.id }] } })).toEqual([oldTask]);
  const render = async () => renderToStaticMarkup(await DailyReportDetailPage({ params: Promise.resolve({ date: sourceDate }) }));
  const html = await render();
  expect(html).toContain("旧候选任务 · inbox");
  expect(html).toContain("我已完成此任务");
  expect(html).not.toContain("别日旧任务");
  const audits = () => prisma.auditLog.findMany({ where: { entityType: "task", entityId: taskId, action: "update_status" } });
  expect(await audits()).toEqual([]);
  await expect(completeHistoricalTask(date, taskId)).rejects.toThrow(/belong/);
  await expect(completeHistoricalTask(sourceDate, otherTask.id)).rejects.toThrow(/belong/);
  expect(await audits()).toEqual([]);
  const before = new Date();
  await completeHistoricalTask(sourceDate, taskId);
  await completeHistoricalTask(sourceDate, taskId);
  expect(await prisma.task.findUnique({ where: { id: taskId } })).toEqual({ ...oldTask, status: "done", updatedAt: expect.any(Date) });
  expect(await prisma.task.findUnique({ where: { id: otherTask.id } })).toEqual(otherTask);
  expect(await audits()).toEqual([expect.objectContaining({ fromValue: "inbox", toValue: "done", createdAt: expect.any(Date) })]);
  expect((await audits())[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(await render()).toContain("旧候选任务 · done");
});
