"use server";

import { revalidatePath } from "next/cache";
import {
  recordCandidateMoveWithUndo,
  recordCandidatePriorityWithUndo,
  recordCandidateWatchWithUndo,
  type UndoReceipt
} from "@/server/services/globalUndo";

export async function moveCandidatePool(
  candidateId: string,
  toPoolName: string
): Promise<UndoReceipt | null> {
  const receipt = await recordCandidateMoveWithUndo(candidateId, toPoolName);
  revalidatePath("/inbox/pools");
  revalidatePath("/dashboard/today");
  return receipt;
}

export async function watchCandidateAction(candidateId: string): Promise<UndoReceipt | null> {
  const receipt = await recordCandidateWatchWithUndo(candidateId);
  revalidatePath("/inbox/pools");
  revalidatePath("/dashboard/today");
  return receipt;
}

export async function updateCandidatePriorityAction(
  candidateId: string,
  priority: string
): Promise<UndoReceipt | null> {
  const receipt = await recordCandidatePriorityWithUndo(candidateId, priority);
  revalidatePath("/inbox/pools");
  revalidatePath("/dashboard/today");
  return receipt;
}
