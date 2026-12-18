"use server";

import { revalidatePath } from "next/cache";
import {
  recordCandidatePromoteTaskWithUndo,
  recordMemoPromoteTaskWithUndo,
  recordSignalPromoteTaskWithUndo,
  recordTaskCreateWithUndo,
  recordTaskStatusWithUndo,
  recordTaskUpdateWithUndo,
  type UndoReceipt
} from "@/server/services/globalUndo";
import type { UpdateTaskInput } from "@/server/services/tasks";

export async function promoteMemoAction(memoId: string): Promise<UndoReceipt | null> {
  const receipt = await recordMemoPromoteTaskWithUndo(memoId);
  revalidatePath("/inbox/memo");
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/today");
  return receipt ? { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope } : null;
}

export async function createManualTaskAction(input: {
  title: string;
  description?: string | null;
  priority?: string | null;
}): Promise<UndoReceipt> {
  const receipt = await recordTaskCreateWithUndo(input);
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/today");
  return { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope };
}

export async function promoteSignalToTaskAction(signalId: string): Promise<UndoReceipt | null> {
  const receipt = await recordSignalPromoteTaskWithUndo(signalId);
  revalidatePath("/dashboard/tasks");
  revalidatePath("/inbox/pools");
  return receipt ? { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope } : null;
}

export async function promoteCandidateToTaskAction(
  candidateId: string
): Promise<UndoReceipt | null> {
  const receipt = await recordCandidatePromoteTaskWithUndo(candidateId);
  revalidatePath("/dashboard/tasks");
  revalidatePath("/inbox/pools");
  return receipt ? { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope } : null;
}

export async function updateTaskStatusAction(
  taskId: string,
  status: string
): Promise<UndoReceipt | null> {
  const receipt = await recordTaskStatusWithUndo(taskId, status);
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/today");
  return receipt;
}

export async function updateTaskAction(
  taskId: string,
  input: UpdateTaskInput
): Promise<UndoReceipt | null> {
  const receipt = await recordTaskUpdateWithUndo(taskId, input);
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/today");
  return receipt;
}
