"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db";
import { appendUsageEvent, validDate } from "@/server/services/dailyRecovery";
import { draftSignalEdit, finalizeSignal } from "@/server/services/review";
import { listReportTasks, promoteSignalToTask, updateTaskStatus } from "@/server/services/tasks";

async function requireReport(date: string) {
  validDate(date);
  if (!await prisma.dailyReport.findUnique({ where: { date } })) throw new Error("Report not found");
}
export async function recordReportUsage(date: string, action: "view" | "read") {
  await requireReport(date);
  if (action !== "view" && action !== "read") throw new Error("Invalid report action");
  await appendUsageEvent(process.cwd(), { action, report_date: date, entity_type: "daily_report", entity_id: date });
  revalidatePath("/settings/system-health");
}
export async function confirmHistoricalSignal(date: string, id: string, pool: string) {
  await requireReport(date);
  const signal = await prisma.signal.findUnique({ where: { id } });
  if (!signal || signal.stream !== "daily" || signal.date !== date) throw new Error("Signal does not belong to report");
  if (pool !== (signal.finalPool ?? signal.suggestedPool)) await draftSignalEdit(id, { type: "set_pool", pool });
  await finalizeSignal(id);
  revalidatePath(`/library/reports/${date}`);
  revalidatePath("/settings/system-health");
}
export async function createHistoricalTask(date: string, id: string) {
  await requireReport(date);
  const signal = await prisma.signal.findUnique({ where: { id } });
  if (!signal || signal.stream !== "daily" || signal.date !== date) throw new Error("Signal does not belong to report");
  const taskId = await promoteSignalToTask(id);
  revalidatePath(`/library/reports/${date}`);
  revalidatePath("/dashboard/tasks");
  return taskId;
}
export async function completeHistoricalTask(date: string, id: string) {
  await requireReport(date);
  if (typeof id !== "string" || !id) throw new Error("Task does not belong to report");
  const [task] = await listReportTasks(date, id);
  if (!task) throw new Error("Task does not belong to report");
  if (task.status !== "done") await updateTaskStatus(id, "done");
  revalidatePath(`/library/reports/${date}`);
  revalidatePath("/settings/system-health");
  revalidatePath("/dashboard/tasks");
}
