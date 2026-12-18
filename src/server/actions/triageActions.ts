"use server";

import { revalidatePath } from "next/cache";
import {
  quickTriageSignal,
  undoBehaviorEvent,
  type QuickTriageInput
} from "@/server/services/behaviorEvent";
import { finalizeAllPending } from "@/server/services/review";

export type TriageActionResult =
  | { ok: true; eventId: string; signalId: string; label: string }
  | { ok: false; message: string };

export async function quickTriageAction(input: QuickTriageInput): Promise<TriageActionResult> {
  try {
    const result = await quickTriageSignal(input);
    revalidatePath("/dashboard/today");
    revalidatePath("/inbox/today");
    revalidatePath("/inbox/pools");
    return result;
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "操作失败，请重试。" };
  }
}

export async function undoTriageAction(
  eventId: string
): Promise<{ ok: boolean; message: string }> {
  try {
    const result = await undoBehaviorEvent(eventId);
    if (result.ok) {
      revalidatePath("/dashboard/today");
      revalidatePath("/inbox/today");
      revalidatePath("/inbox/pools");
    }
    return { ok: result.ok, message: result.message };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "撤回失败，请重试。" };
  }
}

export async function finalizeAllTodayAction(
  date: string
): Promise<{ ok: boolean; finalized: number; message: string }> {
  try {
    const finalized = await finalizeAllPending(date);
    revalidatePath("/dashboard/today");
    revalidatePath("/inbox/today");
    revalidatePath("/inbox/pools");
    return { ok: true, finalized, message: `已批量确认 ${finalized} 条待处理记录。` };
  } catch (error) {
    return {
      ok: false,
      finalized: 0,
      message: error instanceof Error ? error.message : "批量确认失败，请重试。"
    };
  }
}
