import type { Prisma } from "@prisma/client";
import { findLegacySourceTasks, groupSourceCandidates, resolveCandidateSourceGroups, sourceBlocksPractice } from "@/server/services/candidateSignal";
import { prisma } from "@/server/db";
import { getLatestDailyDate } from "@/server/services/dailyView";
import type { TaskItem } from "@/shared/tasks";
import { ACTIVE_TASK_STATUSES, assertValidTaskStatus } from "@/shared/tasks";
import { canPromoteItem } from "@/shared/signalStatus";

export type { TaskItem } from "@/shared/tasks";

function mapTask(t: {
  id: string;
  title: string;
  description: string | null;
  origin: string;
  linkedSignalId: string | null;
  linkedCandidateId: string | null;
  linkedReportId: string | null;
  status: string;
  priority: string | null;
  createdAt: Date;
}): TaskItem {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    origin: t.origin,
    linkedSignalId: t.linkedSignalId,
    linkedCandidateId: t.linkedCandidateId,
    linkedReportId: t.linkedReportId,
    status: t.status,
    priority: t.priority,
    createdAt: t.createdAt
  };
}

function assertPromotable(input: {
  humanStatus: string | null;
  status: string | null;
  finalPool: string | null;
}): void {
  const humanStatus = input.humanStatus ?? "pending";
  if (!canPromoteItem({ humanStatus, status: input.status, finalPool: input.finalPool })) {
    if (humanStatus === "pending") {
      throw new Error("item must be triaged before converting to task");
    }
    throw new Error("cannot convert dropped item to task");
  }
}

function assertSourcePromotable(
  source: Parameters<typeof sourceBlocksPractice>[0],
  siblings: Parameters<typeof sourceBlocksPractice>[0][] = []
) {
  if (sourceBlocksPractice(source) || siblings.some(sourceBlocksPractice)) {
    throw new Error("cannot convert archived or dropped source to task");
  }
}

export async function listTasks(): Promise<TaskItem[]> {
  const rows = await prisma.task.findMany({ orderBy: { createdAt: "desc" } });
  return rows.map(mapTask);
}

export async function listReportTasks(date: string, taskId?: string) {
  const signals = await prisma.signal.findMany({ where: { stream: "daily", date } });
  const groups = await groupSourceCandidates(prisma, signals);
  return prisma.task.findMany({
    where: {
      id: taskId,
      OR: [
        { linkedReportId: date },
        { linkedSignalId: { in: signals.map(({ id }) => id) } },
        { linkedSignalId: null, linkedCandidateId: { in: [...groups.values()].flatMap((rows) => rows.map(({ id }) => id)) } }
      ]
    },
    select: { id: true, title: true, status: true }
  });
}

export async function listActiveTasks(): Promise<TaskItem[]> {
  const rows = await prisma.task.findMany({
    where: { status: { in: [...ACTIVE_TASK_STATUSES] } },
    orderBy: { updatedAt: "desc" },
    take: 8
  });
  return rows.map(mapTask);
}

export async function listTasksGrouped(): Promise<Record<string, TaskItem[]>> {
  const rows = await prisma.task.findMany({ orderBy: { updatedAt: "desc" } });
  const grouped: Record<string, TaskItem[]> = {};
  for (const row of rows) {
    const item = mapTask(row);
    if (!grouped[item.status]) grouped[item.status] = [];
    grouped[item.status]!.push(item);
  }
  return grouped;
}

export async function updateTaskStatus(taskId: string, status: string): Promise<void> {
  assertValidTaskStatus(status);
  const task = await prisma.task.findUnique({ where: { id: taskId } });
  if (!task) throw new Error("task not found");

  await prisma.$transaction([
    prisma.task.update({ where: { id: taskId }, data: { status } }),
    prisma.auditLog.create({
      data: {
        entityType: "task",
        entityId: taskId,
        action: "update_status",
        fromValue: task.status,
        toValue: status
      }
    })
  ]);
}

export type UpdateTaskInput = {
  title?: string;
  description?: string | null;
  priority?: string | null;
};

export async function updateTask(taskId: string, input: UpdateTaskInput): Promise<void> {
  const task = await prisma.task.findUnique({ where: { id: taskId } });
  if (!task) throw new Error("task not found");

  const data: {
    title?: string;
    description?: string | null;
    priority?: string | null;
  } = {};

  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title) throw new Error("task title cannot be empty");
    if (title !== task.title) data.title = title;
  }
  if (input.description !== undefined) {
    const description =
      input.description === null ? null : input.description.trim() || null;
    if (description !== task.description) data.description = description;
  }
  if (input.priority !== undefined) {
    const priority =
      input.priority === null || input.priority === "" ? null : input.priority;
    if (priority !== task.priority) data.priority = priority;
  }

  if (Object.keys(data).length === 0) return;

  const fromValue = JSON.stringify({
    title: task.title,
    description: task.description,
    priority: task.priority
  });
  const toValue = JSON.stringify({
    title: data.title ?? task.title,
    description: data.description !== undefined ? data.description : task.description,
    priority: data.priority !== undefined ? data.priority : task.priority
  });

  await prisma.$transaction([
    prisma.task.update({ where: { id: taskId }, data }),
    prisma.auditLog.create({
      data: {
        entityType: "task",
        entityId: taskId,
        action: "update_fields",
        fromValue,
        toValue
      }
    })
  ]);
}

export async function promoteSignalToTask(signalId: string): Promise<string> {
  return prisma.$transaction(async (tx) => {
    // A practice can also reuse or create the task linked to this signal.
    await tx.$executeRaw`UPDATE "Signal" SET "id" = "id" WHERE "id" = ${signalId}`;
    const signal = await tx.signal.findUnique({ where: { id: signalId } });
    if (!signal) throw new Error("signal not found");
    assertPromotable(signal);

    const existing = await tx.task.findFirst({ where: { linkedSignalId: signal.id } });
    if (existing) return existing.id;
    const groups = await groupSourceCandidates(tx, [signal]);
    const [legacy] = await findLegacySourceTasks(tx, groups);
    if (legacy) return legacy.task.id;
    assertSourcePromotable(signal, groups.get(signal.id));

    const report = signal.date
      ? await tx.dailyReport.findUnique({ where: { date: signal.date }, select: { date: true } })
      : null;
    const created = await tx.task.create({
      data: {
        title: signal.title ?? "(untitled)",
        description: signal.reason,
        origin: "signal",
        linkedSignalId: signal.id,
        linkedReportId: report?.date ?? null,
        status: "inbox",
        priority: signal.priority
      }
    });
    await tx.auditLog.create({
      data: {
        entityType: "signal",
        entityId: signalId,
        action: "promote_to_task",
        toValue: created.id
      }
    });
    return created.id;
  });
}

export async function promoteCandidateToTask(candidateId: string): Promise<string> {
  return prisma.$transaction(async (tx) => {
    // Serialize with practice confirmation before looking for existing tasks.
    await tx.$executeRaw`UPDATE "Candidate" SET "id" = "id" WHERE "id" = ${candidateId}`;
    return promoteCandidateInTransaction(tx, candidateId);
  });
}

export async function promoteCandidateInTransaction(
  tx: Prisma.TransactionClient, candidateId: string, practice?: { date: string; description: string }
): Promise<string> {
  const candidate = await tx.candidate.findUnique({ where: { id: candidateId } });
  if (!candidate) throw new Error("candidate not found");
  assertPromotable(candidate);

  const orderBy = [{ createdAt: "asc" }, { id: "asc" }] satisfies Prisma.TaskOrderByWithRelationInput[];
  const existingByCandidate = await tx.task.findFirst({ where: { linkedCandidateId: candidate.id }, orderBy });
  const { signals, groups } = await resolveCandidateSourceGroups(tx, [candidate]);
  const signal = signals.get(candidate.id);
  const linkedSignalId = signal?.id ?? null;
  const existing = existingByCandidate ?? (linkedSignalId
    ? await tx.task.findFirst({ where: { linkedSignalId }, orderBy })
    : null) ?? (signal ? (await findLegacySourceTasks(tx, groups))[0]?.task : undefined);
  if (existing) return existing.id;

  assertSourcePromotable(candidate, signal ? [signal, ...(groups.get(signal.id) ?? [])] : []);

  const sourceReport = !practice && candidate.date
    ? await tx.dailyReport.findUnique({ where: { date: candidate.date }, select: { date: true } })
    : null;
  const created = await tx.task.create({
    data: {
      title: candidate.title ?? "(untitled)",
      description: practice?.description ?? candidate.reason,
      origin: practice ? "practice" : "signal",
      linkedSignalId,
      linkedCandidateId: candidate.id,
      linkedReportId: practice?.date ?? sourceReport?.date ?? null,
      status: practice ? "today" : "inbox",
      priority: candidate.priority
    }
  });
  await tx.auditLog.create({
    data: { entityType: "candidate", entityId: candidateId, action: "promote_to_task", toValue: created.id }
  });
  return created.id;
}

export async function promoteMemoToTask(memoId: string): Promise<string> {
  const memo = await prisma.memo.findUnique({ where: { id: memoId } });
  if (!memo) throw new Error("memo not found");

  const task = await prisma.$transaction(async (tx) => {
    const created = await tx.task.create({
      data: {
        title: memo.text,
        origin: "memo",
        status: "inbox",
        linkedSignalId: memo.linkedSignalId,
        description: memo.sourceContext ? `from: ${memo.sourceContext}` : null
      }
    });
    await tx.memo.delete({ where: { id: memoId } });
    await tx.auditLog.create({
      data: {
        entityType: "memo",
        entityId: memoId,
        action: "promote_to_task",
        toValue: created.id
      }
    });
    return created;
  });

  return task.id;
}

export async function createManualTask(input: {
  title: string;
  description?: string | null;
  priority?: string | null;
  status?: string;
}): Promise<string> {
  const title = input.title.trim();
  if (!title) throw new Error("task title cannot be empty");
  const status = input.status ?? "inbox";
  assertValidTaskStatus(status);
  const description =
    input.description === undefined || input.description === null
      ? null
      : input.description.trim() || null;
  const priority =
    input.priority === undefined || input.priority === null || input.priority === ""
      ? null
      : input.priority;

  const task = await prisma.$transaction(async (tx) => {
    const created = await tx.task.create({
      data: {
        title,
        description,
        priority,
        origin: "manual",
        status
      }
    });
    await tx.auditLog.create({
      data: {
        entityType: "task",
        entityId: created.id,
        action: "create_manual",
        toValue: title
      }
    });
    return created;
  });
  return task.id;
}

/** Idempotent practice → today Task. Marker: `[practice:YYYY-MM-DD:index]` in description. */
export function practiceTaskMarker(date: string, practiceIndex: number): string {
  return `[practice:${date}:${practiceIndex}]`;
}

export async function createPracticeTask(input: {
  date: string;
  practiceIndex: number;
  title: string;
  body: string;
}): Promise<{ taskId: string; created: boolean }> {
  const marker = practiceTaskMarker(input.date, input.practiceIndex);
  const title = input.title.trim() || "今日练习";
  const body = input.body.trim();
  const description = body ? `${marker}\n${body}` : marker;

  return prisma.$transaction(async (tx) => {
    const existing = await tx.task.findFirst({
      where: {
        origin: "practice",
        description: { contains: marker }
      },
      select: { id: true }
    });
    if (existing) return { taskId: existing.id, created: false };

    const created = await tx.task.create({
      data: {
        title,
        description,
        origin: "practice",
        status: "today"
      }
    });
    await tx.auditLog.create({
      data: {
        entityType: "task",
        entityId: created.id,
        action: "create_practice",
        toValue: JSON.stringify({ date: input.date, index: input.practiceIndex, title })
      }
    });
    return { taskId: created.id, created: true };
  });
}

export async function findPracticeTaskId(
  date: string,
  practiceIndex: number
): Promise<string | null> {
  const marker = practiceTaskMarker(date, practiceIndex);
  const row = await prisma.task.findFirst({
    where: { origin: "practice", description: { contains: marker } },
    select: { id: true }
  });
  return row?.id ?? null;
}

export async function getLatestDailyDateForTasks(): Promise<string | null> {
  return getLatestDailyDate();
}
