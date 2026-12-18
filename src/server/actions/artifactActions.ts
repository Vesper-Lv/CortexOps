"use server";

import { revalidatePath } from "next/cache";
import {
  recordArtifactStatusWithUndo,
  recordCandidatePromoteArtifactWithUndo,
  recordSignalPromoteArtifactWithUndo,
  recordTaskPromoteArtifactWithUndo,
  type UndoReceipt
} from "@/server/services/globalUndo";

export async function promoteCandidateToArtifactAction(
  candidateId: string
): Promise<UndoReceipt | null> {
  const receipt = await recordCandidatePromoteArtifactWithUndo(candidateId);
  revalidatePath("/library/artifacts");
  revalidatePath("/inbox/pools");
  return receipt ? { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope } : null;
}

export async function promoteSignalToArtifactAction(
  signalId: string
): Promise<UndoReceipt | null> {
  const receipt = await recordSignalPromoteArtifactWithUndo(signalId);
  revalidatePath("/library/artifacts");
  return receipt ? { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope } : null;
}

export async function promoteTaskToArtifactAction(
  taskId: string
): Promise<UndoReceipt | null> {
  const receipt = await recordTaskPromoteArtifactWithUndo(taskId);
  revalidatePath("/library/artifacts");
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/today");
  return receipt ? { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope } : null;
}

export async function updateArtifactStatusAction(
  artifactId: string,
  status: string
): Promise<UndoReceipt | null> {
  const receipt = await recordArtifactStatusWithUndo(artifactId, status);
  revalidatePath("/library/artifacts");
  return receipt;
}
