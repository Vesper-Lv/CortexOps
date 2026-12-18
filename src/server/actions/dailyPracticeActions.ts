"use server";

import { revalidatePath } from "next/cache";
import { DailyPracticeError, updateDailyPractice } from "@/server/services/dailyPractice";

export async function updateDailyPracticeAction(...args: Parameters<typeof updateDailyPractice>) {
  let entry: Awaited<ReturnType<typeof updateDailyPractice>>;
  try {
    entry = await updateDailyPractice(...args);
  } catch (error) {
    if (!(error instanceof DailyPracticeError)) throw error;
    return { ok: false, code: error.code, message: error.message } as const;
  }
  revalidatePath("/dashboard/today");
  if (entry.decision.status === "confirmed") {
    revalidatePath("/dashboard/tasks");
    revalidatePath("/inbox/pools");
    revalidatePath(`/library/reports/${args[0]}`);
  }
  return { ok: true, entry } as const;
}
