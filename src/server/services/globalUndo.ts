import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { prisma } from "@/server/db";
import { nextSignalVersion } from "@/server/signalVersion";
import {
  quickTriageSignal,
  undoBehaviorEvent,
  type QuickTriageInput
} from "@/server/services/behaviorEvent";
import {
  moveCandidatePool,
  updateCandidatePriority,
  watchCandidate
} from "@/server/services/candidatePools";
import { updateMemo, toggleMemo } from "@/server/services/memos";
import {
  promoteCandidateToTask,
  promoteMemoToTask,
  promoteSignalToTask,
  updateTask,
  updateTaskStatus,
  type UpdateTaskInput
} from "@/server/services/tasks";
import {
  promoteCandidateToArtifact,
  promoteSignalToArtifact,
  promoteTaskToArtifact,
  updateArtifactStatus
} from "@/server/services/artifacts";
import {
  activateFocusRule,
  archiveFocusRule,
  extendFocusRule,
  pauseFocusRule,
  saveFocusRule,
  syncFocusPolicyToDisk,
  type SaveFocusRuleInput
} from "@/server/services/focusRules";
import { finalizeAllPending, finalizeSignal } from "@/server/services/review";
import { resolveCortexDataRoot } from "@/server/services/globalSearch";

export type UndoReceipt = {
  undoId: string;
  label: string;
  scope: string;
};

export type LatestUndoSummary = {
  id: string;
  label: string;
  scope: string;
  pendingCount: number;
};

export type UndoExecutionResult = {
  ok: boolean;
  undoneId?: string;
  label?: string;
  scope?: string;
  message: string;
  remainingCount: number;
};

async function createUndoEntry(input: {
  scope: string;
  actionType: string;
  label: string;
  payload: Record<string, unknown>;
}): Promise<UndoReceipt> {
  const row = await prisma.undoEntry.create({
    data: {
      scope: input.scope,
      actionType: input.actionType,
      label: input.label,
      payloadJson: JSON.stringify(input.payload)
    }
  });
  return { undoId: row.id, label: row.label, scope: row.scope };
}

export async function getLatestUndoable(): Promise<LatestUndoSummary | null> {
  const [latest, pendingCount] = await Promise.all([
    prisma.undoEntry.findFirst({
      where: { undoneAt: null },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    }),
    prisma.undoEntry.count({ where: { undoneAt: null } })
  ]);
  if (!latest) return null;
  return {
    id: latest.id,
    label: latest.label,
    scope: latest.scope,
    pendingCount
  };
}

// ---------- Candidate Pools ----------

async function snapshotCandidateAndLinkedSignal(candidateId: string) {
  const candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
  if (!candidate) return null;
  let linkedSignal: {
    id: string;
    finalPool: string | null;
    status: string | null;
    humanStatus: string | null;
    priority: string | null;
  } | null = null;
  if (candidate.recordKey.startsWith("signal-sync:")) {
    const signalKey = candidate.recordKey.slice("signal-sync:".length);
    const sig = await prisma.signal.findUnique({
      where: { recordKey: signalKey },
      select: { id: true, finalPool: true, status: true, humanStatus: true, priority: true }
    });
    if (sig) linkedSignal = sig;
  }
  return {
    candidate: {
      id: candidate.id,
      poolName: candidate.poolName,
      finalPool: candidate.finalPool,
      status: candidate.status,
      humanStatus: candidate.humanStatus,
      priority: candidate.priority
    },
    linkedSignal
  };
}

const POOL_LABELS: Record<string, string> = {
  product: "产品池",
  engineering: "工程池",
  paper: "论文池",
  archive: "归档",
  drop: "软删除"
};

export async function recordCandidateMoveWithUndo(
  candidateId: string,
  toPoolName: string
): Promise<UndoReceipt | null> {
  const before = await snapshotCandidateAndLinkedSignal(candidateId);
  await moveCandidatePool(candidateId, toPoolName);
  if (!before) return null;
  const after = await prisma.candidate.findUnique({ where: { id: candidateId } });
  if (!after || after.poolName === before.candidate.poolName) return null;
  const label = toPoolName === "drop" ? "已移入软删除" : `已移入${POOL_LABELS[toPoolName] ?? toPoolName}`;
  return createUndoEntry({
    scope: "pools",
    actionType: "candidate_update",
    label,
    payload: before
  });
}

export async function recordCandidateWatchWithUndo(
  candidateId: string
): Promise<UndoReceipt | null> {
  const before = await snapshotCandidateAndLinkedSignal(candidateId);
  await watchCandidate(candidateId);
  if (!before) return null;
  return createUndoEntry({
    scope: "pools",
    actionType: "candidate_update",
    label: "已设为持续追踪（watching）",
    payload: before
  });
}

export async function recordCandidatePriorityWithUndo(
  candidateId: string,
  priority: string
): Promise<UndoReceipt | null> {
  const before = await snapshotCandidateAndLinkedSignal(candidateId);
  await updateCandidatePriority(candidateId, priority);
  if (!before || before.candidate.priority === priority) return null;
  return createUndoEntry({
    scope: "pools",
    actionType: "candidate_update",
    label: `优先级已改为 ${priority}`,
    payload: before
  });
}

export async function recordCandidatePromoteTaskWithUndo(
  candidateId: string
): Promise<(UndoReceipt & { taskId: string }) | null> {
  const existingBefore = await prisma.task.findFirst({
    where: { linkedCandidateId: candidateId },
    select: { id: true }
  });
  const taskId = await promoteCandidateToTask(candidateId);
  if (existingBefore && existingBefore.id === taskId) {
    return null;
  }
  const receipt = await createUndoEntry({
    scope: "pools",
    actionType: "task_create",
    label: "已转为 Task",
    payload: { createdTaskId: taskId }
  });
  return { ...receipt, taskId };
}

export async function recordCandidatePromoteArtifactWithUndo(
  candidateId: string
): Promise<(UndoReceipt & { artifactId: string }) | null> {
  const existingBefore = await prisma.artifact.findFirst({
    where: { linkedCandidateId: candidateId },
    select: { id: true }
  });
  const artifactId = await promoteCandidateToArtifact(candidateId);
  if (existingBefore && existingBefore.id === artifactId) {
    return null;
  }
  const receipt = await createUndoEntry({
    scope: "pools",
    actionType: "artifact_create",
    label: "已转为 Portfolio 作品",
    payload: { createdArtifactId: artifactId }
  });
  return { ...receipt, artifactId };
}

// ---------- Memos ----------

export async function recordMemoCreateWithUndo(
  text: string,
  options?: { sourceContext?: string; linkedUrl?: string }
): Promise<(UndoReceipt & { memoId: string }) | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const created = await prisma.memo.create({
    data: {
      text: trimmed,
      sourceContext: options?.sourceContext ?? "manual",
      linkedUrl: options?.linkedUrl ?? null
    }
  });
  const label = options?.sourceContext === "podcast" ? "已加入播客 Memo" : "已新增 Memo";
  const receipt = await createUndoEntry({
    scope: options?.sourceContext === "podcast" ? "podcasts" : "memo",
    actionType: "memo_create",
    label,
    payload: { createdMemoId: created.id }
  });
  return { ...receipt, memoId: created.id };
}

export async function recordMemoUpdateWithUndo(
  id: string,
  text: string
): Promise<UndoReceipt | null> {
  const before = await prisma.memo.findUnique({ where: { id } });
  await updateMemo(id, text);
  if (!before || before.text === text.trim()) return null;
  return createUndoEntry({
    scope: "memo",
    actionType: "memo_update",
    label: "已修改 Memo 内容",
    payload: { id: before.id, text: before.text, status: before.status }
  });
}

export async function recordMemoToggleWithUndo(id: string): Promise<UndoReceipt | null> {
  const before = await prisma.memo.findUnique({ where: { id } });
  if (!before) return null;
  await toggleMemo(id);
  return createUndoEntry({
    scope: "memo",
    actionType: "memo_update",
    label: before.status === "open" ? "已标记 Memo 完成" : "已恢复 Memo 待办",
    payload: { id: before.id, text: before.text, status: before.status }
  });
}

export async function recordMemoDeleteWithUndo(id: string): Promise<UndoReceipt | null> {
  const before = await prisma.memo.findUnique({ where: { id } });
  if (!before) return null;
  await prisma.memo.delete({ where: { id } });
  return createUndoEntry({
    scope: "memo",
    actionType: "memo_delete",
    label: "已删除 Memo",
    payload: {
      id: before.id,
      text: before.text,
      status: before.status,
      sourceContext: before.sourceContext,
      linkedUrl: before.linkedUrl,
      createdAt: before.createdAt.toISOString()
    }
  });
}

export async function recordMemoPromoteTaskWithUndo(
  memoId: string
): Promise<(UndoReceipt & { taskId: string }) | null> {
  const before = await prisma.memo.findUnique({ where: { id: memoId } });
  if (!before) return null;
  const taskId = await promoteMemoToTask(memoId);
  const receipt = await createUndoEntry({
    scope: "memo",
    actionType: "memo_promote_task",
    label: "已将 Memo 转为 Task",
    payload: {
      createdTaskId: taskId,
      memo: {
        id: before.id,
        text: before.text,
        status: before.status,
        sourceContext: before.sourceContext,
        linkedUrl: before.linkedUrl,
        linkedSignalId: before.linkedSignalId,
        createdAt: before.createdAt.toISOString()
      }
    }
  });
  return { ...receipt, taskId };
}

// ---------- Tasks & Artifacts ----------

export async function recordTaskCreateWithUndo(input: {
  title: string;
  description?: string | null;
  priority?: string | null;
}): Promise<UndoReceipt & { taskId: string }> {
  const title = input.title.trim();
  if (!title) throw new Error("task title cannot be empty");
  const description = input.description?.trim() || null;
  const priority = input.priority || null;

  const created = await prisma.$transaction(async (tx) => {
    const task = await tx.task.create({
      data: {
        title,
        description,
        origin: "manual",
        status: "inbox",
        priority
      }
    });
    await tx.auditLog.create({
      data: {
        entityType: "task",
        entityId: task.id,
        action: "create_manual",
        toValue: title
      }
    });
    return task;
  });

  const receipt = await createUndoEntry({
    scope: "tasks",
    actionType: "task_create",
    label: `已新建任务「${title.slice(0, 18)}」`,
    payload: { createdTaskId: created.id }
  });
  return { ...receipt, taskId: created.id };
}

export async function recordTaskStatusWithUndo(
  taskId: string,
  status: string
): Promise<UndoReceipt | null> {
  const before = await prisma.task.findUnique({ where: { id: taskId } });
  if (!before) throw new Error("task not found");
  await updateTaskStatus(taskId, status);
  if (before.status === status) return null;
  return createUndoEntry({
    scope: "tasks",
    actionType: "task_update",
    label: `任务状态已改为 ${status}`,
    payload: {
      id: before.id,
      title: before.title,
      description: before.description,
      priority: before.priority,
      status: before.status
    }
  });
}

export async function recordTaskUpdateWithUndo(
  taskId: string,
  input: UpdateTaskInput
): Promise<UndoReceipt | null> {
  const before = await prisma.task.findUnique({ where: { id: taskId } });
  if (!before) throw new Error("task not found");
  await updateTask(taskId, input);
  return createUndoEntry({
    scope: "tasks",
    actionType: "task_update",
    label: "已更新任务内容",
    payload: {
      id: before.id,
      title: before.title,
      description: before.description,
      priority: before.priority,
      status: before.status
    }
  });
}

export async function recordSignalPromoteTaskWithUndo(
  signalId: string
): Promise<(UndoReceipt & { taskId: string }) | null> {
  const existingBefore = await prisma.task.findFirst({
    where: { linkedSignalId: signalId },
    select: { id: true }
  });
  const taskId = await promoteSignalToTask(signalId);
  if (existingBefore && existingBefore.id === taskId) return null;
  const receipt = await createUndoEntry({
    scope: "tasks",
    actionType: "task_create",
    label: "已将信号转为 Task",
    payload: { createdTaskId: taskId }
  });
  return { ...receipt, taskId };
}

export async function recordTaskPromoteArtifactWithUndo(
  taskId: string
): Promise<(UndoReceipt & { artifactId: string }) | null> {
  const beforeCount = await prisma.artifact.count();
  const artifactId = await promoteTaskToArtifact(taskId);
  const afterCount = await prisma.artifact.count();
  if (afterCount <= beforeCount) return null;
  const receipt = await createUndoEntry({
    scope: "portfolio",
    actionType: "artifact_create",
    label: "已转为 Portfolio 作品",
    payload: { createdArtifactId: artifactId }
  });
  return { ...receipt, artifactId };
}

export async function recordSignalPromoteArtifactWithUndo(
  signalId: string
): Promise<(UndoReceipt & { artifactId: string }) | null> {
  const existingBefore = await prisma.artifact.findFirst({
    where: { linkedSignalId: signalId },
    select: { id: true }
  });
  const artifactId = await promoteSignalToArtifact(signalId);
  if (existingBefore && existingBefore.id === artifactId) return null;
  const receipt = await createUndoEntry({
    scope: "portfolio",
    actionType: "artifact_create",
    label: "已转为 Portfolio 作品",
    payload: { createdArtifactId: artifactId }
  });
  return { ...receipt, artifactId };
}

export async function recordArtifactStatusWithUndo(
  artifactId: string,
  status: string
): Promise<UndoReceipt | null> {
  const before = await prisma.artifact.findUnique({ where: { id: artifactId } });
  if (!before) throw new Error("artifact not found");
  await updateArtifactStatus(artifactId, status);
  if (before.status === status) return null;
  return createUndoEntry({
    scope: "portfolio",
    actionType: "artifact_update",
    label: `作品状态已改为 ${status}`,
    payload: { id: before.id, status: before.status }
  });
}

// ---------- Focus Rules (SQLite + docs/focus-policy.md) ----------

async function readFocusPolicySafe(dataRoot?: string): Promise<string | null> {
  try {
    const root = dataRoot ?? (await resolveCortexDataRoot());
    return await readFile(path.join(root, "docs/focus-policy.md"), "utf8");
  } catch {
    return null;
  }
}

async function writeFocusPolicySafe(content: string, dataRoot?: string): Promise<void> {
  const root = dataRoot ?? (await resolveCortexDataRoot());
  const filePath = path.join(root, "docs/focus-policy.md");
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, filePath);
}

export async function recordFocusRuleCreateOrUpdateWithUndo(
  input: SaveFocusRuleInput,
  dataRoot?: string
): Promise<UndoReceipt> {
  const focusId = input.focusId.trim();
  const before = await prisma.focusRule.findUnique({ where: { focusId } });
  const priorMarkdown = before ? null : await readFocusPolicySafe(dataRoot);
  await saveFocusRule(input);
  try {
    await syncFocusPolicyToDisk(dataRoot);
  } catch {
    // Non-fatal if dataRoot has no docs dir in isolated unit test
  }

  if (!before) {
    return createUndoEntry({
      scope: "focus_rules",
      actionType: "focus_rule_create",
      label: `已新建规则「${input.name.trim()}」`,
      payload: { focusId, priorMarkdown }
    });
  }
  return createUndoEntry({
    scope: "focus_rules",
    actionType: "focus_rule_update",
    label: `已编辑规则「${input.name.trim()}」`,
    payload: {
      focusId: before.focusId,
      name: before.name,
      description: before.description,
      status: before.status,
      priorityBoost: before.priorityBoost,
      sourceTypesJson: before.sourceTypesJson,
      contentTagsJson: before.contentTagsJson,
      candidatePoolBoostJson: before.candidatePoolBoostJson,
      appliesToJson: before.appliesToJson,
      startDate: before.startDate,
      endDate: before.endDate,
      reviewCadence: before.reviewCadence,
      notes: before.notes
    }
  });
}

export async function recordFocusRuleStatusWithUndo(
  focusId: string,
  op: "pause" | "activate" | "archive" | "extend",
  newEndDate?: string,
  dataRoot?: string
): Promise<UndoReceipt | null> {
  const before = await prisma.focusRule.findUnique({ where: { focusId } });
  if (!before) return null;

  let label = "已更新规则";
  if (op === "pause") {
    await pauseFocusRule(focusId);
    label = `已暂停规则「${before.name}」`;
  } else if (op === "activate") {
    await activateFocusRule(focusId);
    label = `已激活规则「${before.name}」`;
  } else if (op === "archive") {
    await archiveFocusRule(focusId);
    label = `已归档规则「${before.name}」`;
  } else if (op === "extend" && newEndDate) {
    await extendFocusRule(focusId, newEndDate);
    label = `已延期规则至 ${newEndDate}`;
  }

  try {
    await syncFocusPolicyToDisk(dataRoot);
  } catch {
    // ignore disk sync failure in tests without docs dir
  }

  return createUndoEntry({
    scope: "focus_rules",
    actionType: "focus_rule_update",
    label,
    payload: {
      focusId: before.focusId,
      name: before.name,
      description: before.description,
      status: before.status,
      priorityBoost: before.priorityBoost,
      sourceTypesJson: before.sourceTypesJson,
      contentTagsJson: before.contentTagsJson,
      candidatePoolBoostJson: before.candidatePoolBoostJson,
      appliesToJson: before.appliesToJson,
      startDate: before.startDate,
      endDate: before.endDate,
      reviewCadence: before.reviewCadence,
      notes: before.notes
    }
  });
}

// ---------- Today Triage & Batch Finalize ----------

export async function recordTriageWithUndo(
  input: QuickTriageInput
): Promise<{ ok: true; eventId: string; signalId: string; label: string; undoId: string }> {
  const result = await quickTriageSignal(input);
  const receipt = await createUndoEntry({
    scope: "today",
    actionType: "behavior_event",
    label: result.label,
    payload: { eventId: result.eventId, signalId: result.signalId }
  });
  return { ...result, undoId: receipt.undoId };
}

export async function recordFinalizeSignalWithUndo(
  signalId: string
): Promise<UndoReceipt | null> {
  const sig = await prisma.signal.findUnique({ where: { id: signalId } });
  if (!sig) return null;
  const syncedKey = `signal-sync:${sig.recordKey}`;
  const priorCand = await prisma.candidate.findUnique({ where: { recordKey: syncedKey } });

  await finalizeSignal(signalId);

  const afterCand = await prisma.candidate.findUnique({ where: { recordKey: syncedKey } });
  return createUndoEntry({
    scope: "today",
    actionType: "signals_batch_finalize",
    label: "已确认该条目",
    payload: {
      signals: [
        {
          id: sig.id,
          humanStatus: sig.humanStatus,
          status: sig.status,
          finalPool: sig.finalPool
        }
      ],
      createdCandidateIds: !priorCand && afterCand ? [afterCand.id] : [],
      priorCandidates: priorCand
        ? [
            {
              id: priorCand.id,
              poolName: priorCand.poolName,
              finalPool: priorCand.finalPool,
              status: priorCand.status,
              humanStatus: priorCand.humanStatus,
              priority: priorCand.priority
            }
          ]
        : []
    }
  });
}

export async function recordFinalizeAllPendingWithUndo(
  date: string
): Promise<{ finalized: number; undoId?: string; label?: string }> {
  const pendingSignals = await prisma.signal.findMany({
    where: {
      stream: "daily",
      date,
      OR: [{ humanStatus: null }, { humanStatus: "pending" }]
    }
  });
  if (pendingSignals.length === 0) {
    return { finalized: 0 };
  }
  const syncedKeys = pendingSignals.map((s) => `signal-sync:${s.recordKey}`);
  const priorCands = await prisma.candidate.findMany({
    where: { recordKey: { in: syncedKeys } }
  });
  const priorByKey = new Map(priorCands.map((c) => [c.recordKey, c]));

  const finalized = await finalizeAllPending(date);
  if (finalized === 0) return { finalized: 0 };

  const afterCands = await prisma.candidate.findMany({
    where: { recordKey: { in: syncedKeys } },
    select: { id: true, recordKey: true }
  });
  const createdCandidateIds = afterCands
    .filter((c) => !priorByKey.has(c.recordKey))
    .map((c) => c.id);

  const receipt = await createUndoEntry({
    scope: "today",
    actionType: "signals_batch_finalize",
    label: `已批量确认 ${finalized} 条记录`,
    payload: {
      signals: pendingSignals.map((sig) => ({
        id: sig.id,
        humanStatus: sig.humanStatus,
        status: sig.status,
        finalPool: sig.finalPool
      })),
      createdCandidateIds,
      priorCandidates: priorCands.map((c) => ({
        id: c.id,
        poolName: c.poolName,
        finalPool: c.finalPool,
        status: c.status,
        humanStatus: c.humanStatus,
        priority: c.priority
      }))
    }
  });
  return { finalized, undoId: receipt.undoId, label: receipt.label };
}

// ---------- Unified Atomic Rollback ----------

export async function undoLatestEntry(
  expectedId?: string,
  dataRoot?: string
): Promise<UndoExecutionResult> {
  const entry = expectedId
    ? await prisma.undoEntry.findUnique({ where: { id: expectedId } })
    : await prisma.undoEntry.findFirst({
        where: { undoneAt: null },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });

  if (!entry || entry.undoneAt) {
    const remainingCount = await prisma.undoEntry.count({ where: { undoneAt: null } });
    return { ok: false, message: "没有可撤回的操作。", remainingCount };
  }

  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(entry.payloadJson) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      message: "撤回快照格式无效。",
      remainingCount: await prisma.undoEntry.count({ where: { undoneAt: null } })
    };
  }

  const now = new Date();

  if (entry.actionType === "behavior_event") {
    const eventId = String(payload.eventId ?? "");
    const res = await undoBehaviorEvent(eventId);
    if (!res.ok) {
      // If the behavior event was already undone, mark the entry undone too to keep stack clean
      await prisma.undoEntry.update({ where: { id: entry.id }, data: { undoneAt: now } });
      const remainingCount = await prisma.undoEntry.count({ where: { undoneAt: null } });
      return { ok: false, message: res.message, remainingCount };
    }
    await prisma.undoEntry.update({ where: { id: entry.id }, data: { undoneAt: now } });
    const remainingCount = await prisma.undoEntry.count({ where: { undoneAt: null } });
    return {
      ok: true,
      undoneId: entry.id,
      label: entry.label,
      scope: entry.scope,
      message: `已撤回：${entry.label}`,
      remainingCount
    };
  }

  let needsFocusDiskSync = false;
  let restoreFocusMarkdown: string | null = null;

  await prisma.$transaction(async (tx) => {
    switch (entry.actionType) {
      case "candidate_update": {
        const cand = payload.candidate as {
          id: string;
          poolName: string;
          finalPool: string | null;
          status: string | null;
          humanStatus: string | null;
          priority: string | null;
        };
        const exists = await tx.candidate.findUnique({ where: { id: cand.id }, select: { id: true } });
        if (exists) {
          await tx.candidate.update({
            where: { id: cand.id },
            data: {
              poolName: cand.poolName,
              finalPool: cand.finalPool,
              status: cand.status,
              humanStatus: cand.humanStatus,
              priority: cand.priority
            }
          });
        }
        const sig = payload.linkedSignal as {
          id: string;
          finalPool: string | null;
          status: string | null;
          humanStatus: string | null;
          priority: string | null;
        } | null;
        if (sig) {
          const curSig = await tx.signal.findUnique({
            where: { id: sig.id },
            select: { id: true, updatedAt: true }
          });
          if (curSig) {
            await tx.signal.update({
              where: { id: sig.id },
              data: {
                finalPool: sig.finalPool,
                status: sig.status,
                humanStatus: sig.humanStatus,
                priority: sig.priority,
                updatedAt: nextSignalVersion(curSig.updatedAt)
              }
            });
          }
        }
        break;
      }

      case "task_create": {
        const taskId = String(payload.createdTaskId ?? "");
        if (taskId) {
          await tx.task.deleteMany({ where: { id: taskId } });
        }
        break;
      }

      case "task_update": {
        const t = payload as {
          id: string;
          title: string;
          description: string | null;
          priority: string | null;
          status: string;
        };
        await tx.task.updateMany({
          where: { id: t.id },
          data: {
            title: t.title,
            description: t.description,
            priority: t.priority,
            status: t.status
          }
        });
        break;
      }

      case "artifact_create": {
        const artifactId = String(payload.createdArtifactId ?? "");
        if (artifactId) {
          await tx.artifact.deleteMany({ where: { id: artifactId } });
        }
        break;
      }

      case "artifact_update": {
        const a = payload as { id: string; status: string };
        await tx.artifact.updateMany({
          where: { id: a.id },
          data: { status: a.status }
        });
        break;
      }

      case "memo_create": {
        const memoId = String(payload.createdMemoId ?? "");
        if (memoId) {
          await tx.memo.deleteMany({ where: { id: memoId } });
        }
        break;
      }

      case "memo_update": {
        const m = payload as { id: string; text: string; status: string };
        await tx.memo.updateMany({
          where: { id: m.id },
          data: { text: m.text, status: m.status }
        });
        break;
      }

      case "memo_delete": {
        const m = payload as {
          id: string;
          text: string;
          status: string;
          sourceContext?: string | null;
          linkedUrl?: string | null;
          createdAt?: string;
        };
        const exists = await tx.memo.findUnique({ where: { id: m.id }, select: { id: true } });
        if (!exists) {
          await tx.memo.create({
            data: {
              id: m.id,
              text: m.text,
              status: m.status,
              sourceContext: m.sourceContext ?? "manual",
              linkedUrl: m.linkedUrl ?? null,
              createdAt: m.createdAt ? new Date(m.createdAt) : new Date()
            }
          });
        }
        break;
      }

      case "memo_promote_task": {
        const p = payload as {
          createdTaskId: string;
          memo: {
            id: string;
            text: string;
            status: string;
            sourceContext?: string | null;
            linkedUrl?: string | null;
            linkedSignalId?: string | null;
            createdAt?: string;
          };
        };
        if (p.createdTaskId) {
          await tx.task.deleteMany({ where: { id: p.createdTaskId } });
        }
        if (p.memo?.id) {
          const exists = await tx.memo.findUnique({ where: { id: p.memo.id }, select: { id: true } });
          if (!exists) {
            await tx.memo.create({
              data: {
                id: p.memo.id,
                text: p.memo.text,
                status: p.memo.status,
                sourceContext: p.memo.sourceContext ?? "manual",
                linkedUrl: p.memo.linkedUrl ?? null,
                linkedSignalId: p.memo.linkedSignalId ?? null,
                createdAt: p.memo.createdAt ? new Date(p.memo.createdAt) : new Date()
              }
            });
          } else {
            await tx.memo.update({
              where: { id: p.memo.id },
              data: { status: p.memo.status, text: p.memo.text }
            });
          }
        }
        break;
      }

      case "focus_rule_create": {
        const focusId = String(payload.focusId ?? "");
        if (focusId) {
          await tx.focusRule.deleteMany({ where: { focusId } });
        }
        if (typeof payload.priorMarkdown === "string") {
          restoreFocusMarkdown = payload.priorMarkdown;
        } else {
          needsFocusDiskSync = true;
        }
        break;
      }

      case "focus_rule_update": {
        const f = payload as {
          focusId: string;
          name: string;
          description: string;
          status: string;
          priorityBoost: string;
          sourceTypesJson: string;
          contentTagsJson: string;
          candidatePoolBoostJson: string;
          appliesToJson: string;
          startDate: string;
          endDate: string | null;
          reviewCadence: string | null;
          notes: string | null;
        };
        await tx.focusRule.upsert({
          where: { focusId: f.focusId },
          create: { ...f },
          update: {
            name: f.name,
            description: f.description,
            status: f.status,
            priorityBoost: f.priorityBoost,
            sourceTypesJson: f.sourceTypesJson,
            contentTagsJson: f.contentTagsJson,
            candidatePoolBoostJson: f.candidatePoolBoostJson,
            appliesToJson: f.appliesToJson,
            startDate: f.startDate,
            endDate: f.endDate,
            reviewCadence: f.reviewCadence,
            notes: f.notes
          }
        });
        needsFocusDiskSync = true;
        break;
      }

      case "signals_batch_finalize": {
        const p = payload as {
          signals: Array<{
            id: string;
            humanStatus: string | null;
            status: string | null;
            finalPool: string | null;
          }>;
          createdCandidateIds: string[];
          priorCandidates: Array<{
            id: string;
            poolName: string;
            finalPool: string | null;
            status: string | null;
            humanStatus: string | null;
            priority: string | null;
          }>;
        };
        for (const sig of p.signals ?? []) {
          const cur = await tx.signal.findUnique({ where: { id: sig.id }, select: { id: true, updatedAt: true } });
          if (cur) {
            await tx.signal.update({
              where: { id: sig.id },
              data: {
                humanStatus: sig.humanStatus,
                status: sig.status,
                finalPool: sig.finalPool,
                updatedAt: nextSignalVersion(cur.updatedAt)
              }
            });
          }
        }
        if (p.createdCandidateIds?.length) {
          await tx.candidate.deleteMany({ where: { id: { in: p.createdCandidateIds } } });
        }
        for (const c of p.priorCandidates ?? []) {
          await tx.candidate.updateMany({
            where: { id: c.id },
            data: {
              poolName: c.poolName,
              finalPool: c.finalPool,
              status: c.status,
              humanStatus: c.humanStatus,
              priority: c.priority
            }
          });
        }
        break;
      }
    }

    await tx.undoEntry.update({
      where: { id: entry.id },
      data: { undoneAt: now }
    });
    await tx.auditLog.create({
      data: {
        entityType: entry.scope,
        entityId: entry.id,
        action: "global_undo",
        fromValue: entry.actionType,
        toValue: entry.label
      }
    });
  });

  if (restoreFocusMarkdown !== null) {
    try {
      await writeFocusPolicySafe(restoreFocusMarkdown, dataRoot);
    } catch {
      // ignore disk failure if isolated
    }
  } else if (needsFocusDiskSync) {
    try {
      await syncFocusPolicyToDisk(dataRoot);
    } catch {
      // ignore disk failure if isolated
    }
  }

  const remainingCount = await prisma.undoEntry.count({ where: { undoneAt: null } });
  return {
    ok: true,
    undoneId: entry.id,
    label: entry.label,
    scope: entry.scope,
    message: `已撤回：${entry.label}`,
    remainingCount
  };
}
