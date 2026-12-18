"use server";

import { revalidatePath } from "next/cache";
import {
  recordMemoCreateWithUndo,
  recordMemoDeleteWithUndo,
  recordMemoToggleWithUndo,
  recordMemoUpdateWithUndo,
  type UndoReceipt
} from "@/server/services/globalUndo";

export async function addMemoAction(formData: FormData): Promise<UndoReceipt | null> {
  const receipt = await recordMemoCreateWithUndo(String(formData.get("text") ?? ""));
  revalidatePath("/inbox/memo");
  return receipt ? { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope } : null;
}

export async function createPodcastMemoAction(input: {
  text: string;
  linkedUrl?: string;
}): Promise<UndoReceipt | null> {
  const receipt = await recordMemoCreateWithUndo(input.text, {
    sourceContext: "podcast",
    linkedUrl: input.linkedUrl
  });
  revalidatePath("/inbox/memo");
  revalidatePath("/podcasts");
  return receipt ? { undoId: receipt.undoId, label: receipt.label, scope: receipt.scope } : null;
}

export async function updateMemoAction(id: string, text: string): Promise<UndoReceipt | null> {
  const receipt = await recordMemoUpdateWithUndo(id, text);
  revalidatePath("/inbox/memo");
  return receipt;
}

export async function toggleMemoAction(id: string): Promise<UndoReceipt | null> {
  const receipt = await recordMemoToggleWithUndo(id);
  revalidatePath("/inbox/memo");
  return receipt;
}

export async function deleteMemoAction(id: string): Promise<UndoReceipt | null> {
  const receipt = await recordMemoDeleteWithUndo(id);
  revalidatePath("/inbox/memo");
  return receipt;
}
