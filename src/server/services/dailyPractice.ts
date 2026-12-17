import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { validDate } from "@/server/services/dailyRecovery";
import { getEligiblePracticeCandidate, rankEngineeringPracticeItems, type PracticeCandidate } from "@/server/services/poolRanking";
import { promoteCandidateInTransaction } from "@/server/services/tasks";

type Choice = Pick<PracticeCandidate, "id" | "title" | "sourceDate" | "suggestion">;
type PracticeDecision =
  | { status: "draft"; choice: Choice }
  | { status: "skipped" }
  | { status: "confirmed"; choice: Choice; taskId: string };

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

export async function getDailyPractice(date: string) {
  const entry = await readEntry(prisma, date);
  const decision = entry?.decision;
  if (decision?.status === "confirmed") {
    const task = await prisma.task.findUnique({
      where: { id: decision.taskId },
      select: { id: true, title: true }
    });
    return { entry, candidates: [], task };
  }

  return { entry, candidates: await rankEngineeringPracticeItems(date), task: null };
}

function reviewedChoice(item: PracticeCandidate): Choice {
  return { id: item.id, title: item.title, sourceDate: item.sourceDate, suggestion: item.suggestion };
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
  validDate(typeof date === "string" ? date : "");
  if (!command || !["draft", "skip", "confirm"].includes(command.type) ||
      (command.type !== "skip" && (typeof command.selection?.candidateId !== "string" || typeof command.selection?.version !== "string"))) {
    throw new Error("请选择有效的练习候选。");
  }
  return prisma.$transaction(async (tx) => {
    // Take SQLite's write lock before reading the date's selection or candidate/task state.
    await tx.$executeRaw`UPDATE "AuditLog" SET "id" = "id" WHERE "entityType" = 'daily_practice' AND "entityId" = ${date}`;
    const previous = await readEntry(tx, date);
    const decision = previous?.decision;
    if (previous && decision?.status === "confirmed") {
      if (command.type === "confirm" && decision.choice.id === command.selection.candidateId) return previous;
      throw new Error("这一天的练习已经确认，请刷新页面查看任务。");
    }
    if (previous && command.type === "skip" && decision?.status === "skipped") return previous;
    if ((previous?.revision ?? null) !== expectedRevision) {
      throw new Error("练习选择已更新，请刷新页面后重新确认。");
    }

    if (!previous) {
      const report = await tx.dailyReport.findUnique({ where: { date }, select: { id: true } });
      const signal = report ? null : await tx.signal.findFirst({ where: { date, stream: "daily" }, select: { id: true } });
      if (!report && !signal) throw new Error("未找到这一天的日报或分拣记录。");
    }
    if (command.type === "skip") return writeEntry(tx, date, previous, { status: "skipped" });

    const item = await getEligiblePracticeCandidate(command.selection.candidateId, date, tx);
    if (!item || item.version !== command.selection.version) {
      throw new Error("候选已更新或不再适合练习，请刷新页面查看。");
    }
    const choice = reviewedChoice(item);
    if (command.type === "draft") {
      if (previous && decision?.status === "draft" && JSON.stringify(decision.choice) === JSON.stringify(choice)) return previous;
      return writeEntry(tx, date, previous, { status: "draft", choice });
    }
    if (decision?.status === "skipped" || (decision?.status === "draft" && decision.choice.id !== item.id)) {
      throw new Error("请先将要确认的候选保存为练习草稿。");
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
    const taskId = await promoteCandidateInTransaction(tx, item.id, date);
    return writeEntry(tx, date, previous, { status: "confirmed", choice, taskId });
  });
}
