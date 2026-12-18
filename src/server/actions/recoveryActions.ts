"use server";

import { revalidatePath } from "next/cache";
import { queueRecoveryControl, type ControlInput } from "@/server/services/dailyRecovery";

export async function requestRecoveryControl(input: ControlInput) {
  const request = await queueRecoveryControl(process.cwd(), input);
  revalidatePath("/settings/system-health");
  return { id: request.id, message: "操作已排队，等待恢复 worker 检查；收到通知不会自动激活模型。" };
}
