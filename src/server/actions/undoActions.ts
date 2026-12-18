"use server";

import { revalidatePath } from "next/cache";
import {
  getLatestUndoable,
  undoLatestEntry,
  type LatestUndoSummary,
  type UndoExecutionResult
} from "@/server/services/globalUndo";

function revalidateAllWorkspacePaths() {
  revalidatePath("/dashboard/today");
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/weekly");
  revalidatePath("/dashboard/monthly");
  revalidatePath("/inbox/today");
  revalidatePath("/inbox/pools");
  revalidatePath("/inbox/memo");
  revalidatePath("/inbox/backlog");
  revalidatePath("/library/artifacts");
  revalidatePath("/podcasts");
  revalidatePath("/settings/focus-rules");
  revalidatePath("/settings/system-health");
}

export async function getLatestUndoAction(): Promise<LatestUndoSummary | null> {
  return getLatestUndoable();
}

export async function undoLatestGlobalAction(expectedId?: string): Promise<UndoExecutionResult> {
  try {
    const res = await undoLatestEntry(expectedId);
    if (res.ok) {
      revalidateAllWorkspacePaths();
    }
    return res;
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "撤回失败，请重试。",
      remainingCount: 0
    };
  }
}
