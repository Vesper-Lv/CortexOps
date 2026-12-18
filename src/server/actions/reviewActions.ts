"use server";

import { revalidatePath } from "next/cache";
import {
  DailyReadingError,
  draftSignalEdit,
  finalizeReviewedSignals,
  setDailyReadingMembership,
  type DraftAction
} from "@/server/services/review";
import {
  recordFinalizeAllPendingWithUndo,
  recordFinalizeSignalWithUndo,
  type UndoReceipt
} from "@/server/services/globalUndo";

function revalidateInboxPaths() {
  revalidatePath("/inbox/today");
  revalidatePath("/dashboard/today");
  revalidatePath("/inbox/pools");
}

export async function submitDraft(signalId: string, action: DraftAction) {
  await draftSignalEdit(signalId, action);
  revalidatePath("/inbox/today");
  revalidatePath("/dashboard/today");
}

export async function finalizeSignalAction(signalId: string): Promise<UndoReceipt | null> {
  const receipt = await recordFinalizeSignalWithUndo(signalId);
  revalidateInboxPaths();
  return receipt;
}

export async function finalizeAllAction(date: string): Promise<UndoReceipt | null> {
  const res = await recordFinalizeAllPendingWithUndo(date);
  revalidateInboxPaths();
  return res.undoId ? { undoId: res.undoId, label: res.label ?? "批量确认", scope: "today" } : null;
}

export async function setDailyReadingMembershipAction(
  date: string,
  signalIds: string[],
  desiredState: "selected" | "not_selected"
) {
  try {
    await setDailyReadingMembership(date, signalIds, desiredState);
  } catch (error) {
    if (!(error instanceof DailyReadingError)) throw error;
    return { ok: false, code: error.code, message: error.message } as const;
  }
  revalidateInboxPaths();
  revalidatePath(`/library/reports/${date}`);
  return { ok: true } as const;
}

export async function confirmReviewedReadingAction(
  date: string,
  signalIds: string[],
  expectedVersions: Record<string, string>
) {
  const ids = new Set(signalIds);
  if (!expectedVersions || typeof expectedVersions !== "object" || Array.isArray(expectedVersions)
    || ids.size === 0 || Object.keys(expectedVersions).length !== ids.size
    || [...ids].some((id) => {
      if (!Object.hasOwn(expectedVersions, id)) return true;
      const version = expectedVersions[id];
      return typeof version !== "string" || !Number.isFinite(Date.parse(version))
        || new Date(version).toISOString() !== version;
    })) {
    return { ok: false, code: "stale_review", message: "请重新审阅所有待确认条目。" } as const;
  }
  let confirmed: number;
  try {
    confirmed = await finalizeReviewedSignals(date, signalIds, expectedVersions);
  } catch (error) {
    if (!(error instanceof DailyReadingError)) throw error;
    return { ok: false, code: error.code, message: error.message } as const;
  }
  revalidateInboxPaths();
  revalidatePath(`/library/reports/${date}`);
  revalidatePath("/settings/system-health");
  return { ok: true, confirmed } as const;
}
