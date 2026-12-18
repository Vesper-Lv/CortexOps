import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { validDate } from "@/server/services/dailyRecovery";
import { getEligiblePracticeCandidate, rankEngineeringPracticeItems, type PracticeCandidate } from "@/server/services/poolRanking";
import { getDailyReport, getDailySession } from "@/server/services/dailyReport";
import { findPracticeTaskId, practiceTaskMarker, promoteCandidateInTransaction } from "@/server/services/tasks";

export type PracticeChoice = Pick<PracticeCandidate, "id" | "title" | "sourceDate" | "suggestion"> &
  Partial<Pick<PracticeCandidate, "url" | "summary" | "rationale">>;
type PracticeDecision =
  | { status: "draft"; choice: PracticeChoice }
  | { status: "skipped" }
  | { status: "confirmed"; choice: PracticeChoice; taskId: string };

type PracticeEntry = { revision: string; decision: PracticeDecision; createdAt: Date };
type Selection = { candidateId: string; version: string };
type PracticeCommand =
  | { type: "draft"; selection: Selection }
  | { type: "skip" }
  | { type: "confirm"; selection: Selection };

function practiceScope(date: string) {
  return { entityType: "daily_practice", entityId: date };
}

async function readEntry(db: Prisma.TransactionClient, date: string) {
  const log = await db.auditLog.findFirst({
    where: practiceScope(date),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  return log?.toValue ? {
    revision: log.id,
    decision: JSON.parse(log.toValue) as PracticeDecision,
    createdAt: log.createdAt
  } : null;
}

export class DailyPracticeError extends Error {
  constructor(public readonly code: "invalid" | "unavailable" | "confirmed" | "conflict" | "candidate_changed" | "draft_required", message: string) {
    super(message);
  }
}

function isCalendarDate(date: string) {
  try {
    validDate(date);
    return true;
  } catch {
    return false;
  }
}

async function hasPracticeDay(db: Prisma.TransactionClient, date: string) {
  const report = await db.dailyReport.findUnique({ where: { date }, select: { id: true } });
  return Boolean(report ?? await db.signal.findFirst({ where: { date, stream: "daily" }, select: { id: true } }));
}

async function getLegacyPracticeIndex(date: string, db: Prisma.TransactionClient) {
  const index = (await getDailySession(date, db))?.selectedPracticeIndex;
  return index != null && Number.isInteger(index) && index >= 0 && index <= 2 ? index : null;
}

export async function getLegacyDailyPractice(date: string) {
  const index = await getLegacyPracticeIndex(date, prisma);
  if (index === null) return null;
  const [report, taskId] = await Promise.all([getDailyReport(date), findPracticeTaskId(date, index)]);
  const task = taskId ? await prisma.task.findUnique({ where: { id: taskId }, select: { id: true, title: true, description: true } }) : null;
  const option = report?.practices.find((practice) => practice.index === index) ?? report?.practices[index];
  const taskGoal = task?.description?.replace(practiceTaskMarker(date, index), "").trim();
  return {
    index: option?.index ?? index,
    title: option?.title ?? task?.title ?? `今日练习 #${index + 1}`,
    suggestion: option?.body?.trim() || taskGoal || "",
    taskId: task?.id ?? null,
    taskTitle: task?.title ?? null
  };
}

export async function getDailyPractice(date: string) {
  const empty = { entry: null, candidates: [], task: null, legacy: null, available: false };
  if (!isCalendarDate(date)) return empty;

  const legacy = await getLegacyDailyPractice(date);
  if (legacy) return { ...empty, legacy };

  const entry = await readEntry(prisma, date);
  const decision = entry?.decision;
  if (decision?.status === "confirmed") {
    const task = await prisma.task.findUnique({
      where: { id: decision.taskId },
      select: { id: true, title: true }
    });
    return { ...empty, entry, task };
  }

  const available = await hasPracticeDay(prisma, date);
  const selectedId = decision?.status === "draft" ? decision.choice.id : undefined;
  return { ...empty, entry, available, candidates: available ? await rankEngineeringPracticeItems(date, selectedId) : [] };
}

function reviewedChoice(item: PracticeCandidate): PracticeChoice {
  const { id, title, sourceDate, suggestion, url, summary, rationale } = item;
  return { id, title, sourceDate, suggestion, url, summary, rationale };
}

async function writeEntry(
  db: Prisma.TransactionClient, date: string, previous: Awaited<ReturnType<typeof readEntry>>, decision: PracticeDecision
): Promise<PracticeEntry> {
  const log = await db.auditLog.create({
    data: {
      ...practiceScope(date),
      action: decision.status,
      fromValue: previous ? JSON.stringify(previous.decision) : null,
      toValue: JSON.stringify(decision),
      createdAt: new Date(Math.max(Date.now(), (previous?.createdAt.getTime() ?? 0) + 1))
    }
  });
  return { revision: log.id, decision, createdAt: log.createdAt };
}

export async function updateDailyPractice(
  date: string, expectedRevision: string | null, command: PracticeCommand
): Promise<PracticeEntry> {
  if (typeof date !== "string" || !isCalendarDate(date)) {
    throw new DailyPracticeError("invalid", "请选择有效的日报日期。");
  }
  if (!command || !["draft", "skip", "confirm"].includes(command.type) ||
      (command.type !== "skip" && (typeof command.selection?.candidateId !== "string" || typeof command.selection?.version !== "string"))) {
    throw new DailyPracticeError("invalid", "请选择有效的练习候选。");
  }
  return prisma.$transaction(async (tx) => {
    // Take SQLite's write lock before reading the date's selection or candidate/task state.
    await tx.$executeRaw`UPDATE "AuditLog" SET "id" = "id" WHERE "entityType" = 'daily_practice' AND "entityId" = ${date}`;
    const previous = await readEntry(tx, date);
    const decision = previous?.decision;
    if (previous && decision?.status === "confirmed") {
      if (command.type === "confirm" && decision.choice.id === command.selection.candidateId) return previous;
      throw new DailyPracticeError("confirmed", "这一天的练习已经确认，请刷新页面查看任务。");
    }
    if (await getLegacyPracticeIndex(date, tx) !== null) {
      throw new DailyPracticeError("confirmed", "这一天的历史练习已经确认，请刷新页面查看。");
    }
    if (!await hasPracticeDay(tx, date)) {
      throw new DailyPracticeError("unavailable", "未找到这一天的日报或分拣记录。");
    }
    if (previous && command.type === "skip" && decision?.status === "skipped") return previous;
    if ((previous?.revision ?? null) !== expectedRevision) {
      throw new DailyPracticeError("conflict", "练习选择已更新，请刷新页面后重新确认。");
    }

    if (command.type === "skip") return writeEntry(tx, date, previous, { status: "skipped" });

    const item = await getEligiblePracticeCandidate(command.selection.candidateId, date, tx);
    if (!item || item.version !== command.selection.version) {
      throw new DailyPracticeError("candidate_changed", "候选已更新或不再适合练习，请刷新页面查看。");
    }
    const choice = reviewedChoice(item);
    if (command.type === "draft") {
      if (previous && decision?.status === "draft" && JSON.stringify(decision.choice) === JSON.stringify(choice)) return previous;
      return writeEntry(tx, date, previous, { status: "draft", choice });
    }
    if (decision?.status === "skipped" || (decision?.status === "draft" && decision.choice.id !== item.id)) {
      throw new DailyPracticeError("draft_required", "请先将要确认的候选保存为练习草稿。");
    }

    if (item.pendingTriage) {
      await tx.candidate.update({
        where: { id: item.id },
        data: { humanStatus: "confirmed", status: item.candidateStatus ?? "confirmed", finalPool: item.effectivePool }
      });
      await tx.auditLog.create({
        data: { entityType: "candidate", entityId: item.id, action: "confirm", fromValue: "pending", toValue: "confirmed", rationale: `练习确认 · ${date}` }
      });
    }
    const description = item.suggestion ?? [
      "练习目标待补充",
      `来源标题 · ${item.title}`,
      `来源链接 · ${item.url || "暂无"}`,
      `来源日期 · ${item.sourceDate}`,
      `推荐与分池依据 · ${item.rationale}`
    ].join("\n");
    const taskId = await promoteCandidateInTransaction(tx, item.id, { date, description });
    return writeEntry(tx, date, previous, { status: "confirmed", choice, taskId });
  });
}
