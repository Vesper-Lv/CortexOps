"use server";

import { revalidatePath } from "next/cache";
import {
  draftSignalEdit,
  finalizeAllPending,
  finalizeSignal,
  finalizeReviewedSignals,
  setDailyReadingMembership,
  type DraftAction
} from "@/server/services/review";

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

export async function finalizeSignalAction(signalId: string) {
  await finalizeSignal(signalId);
  revalidateInboxPaths();
}

export async function finalizeAllAction(date: string) {
  await finalizeAllPending(date);
  revalidateInboxPaths();
}

export async function setDailyReadingMembershipAction(
  date: string,
  signalIds: string[],
  desiredState: "selected" | "not_selected"
) {
  await setDailyReadingMembership(date, signalIds, desiredState);
  revalidateInboxPaths();
  revalidatePath(`/library/reports/${date}`);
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
    throw new Error("请重新审阅所有待确认条目。");
  }
  const confirmed = await finalizeReviewedSignals(date, signalIds, expectedVersions);
  revalidateInboxPaths();
  revalidatePath(`/library/reports/${date}`);
  revalidatePath("/settings/system-health");
  return { confirmed };
}
