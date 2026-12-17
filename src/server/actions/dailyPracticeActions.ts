"use server";

import { revalidatePath } from "next/cache";
import { updateDailyPractice } from "@/server/services/dailyPractice";

export async function updateDailyPracticeAction(...args: Parameters<typeof updateDailyPractice>) {
  const result = await updateDailyPractice(...args);
  revalidatePath("/dashboard/today");
  if (result.decision.status === "confirmed") {
    revalidatePath("/dashboard/tasks");
    revalidatePath("/inbox/pools");
    revalidatePath(`/library/reports/${args[0]}`);
  }
  return result;
}
