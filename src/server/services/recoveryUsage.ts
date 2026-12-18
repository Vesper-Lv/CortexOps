import { prisma } from "@/server/db";
import { readUsageEvents, type UsageEvent } from "@/server/services/dailyRecovery";

// Existing audit records are the source of truth for confirmations and completions.
export async function recoveryUsage(root = process.cwd()): Promise<UsageEvent[]> {
  const [events, signals, tasks, audits] = await Promise.all([
    readUsageEvents(root),
    prisma.signal.findMany({ select: { id: true, date: true } }),
    prisma.task.findMany({ select: { id: true, linkedSignalId: true, linkedReportId: true } }),
    prisma.auditLog.findMany({ where: { OR: [{ entityType: "signal", action: "finalize" }, { entityType: "task", action: "update_status", toValue: "done" }] }, orderBy: { createdAt: "asc" } })
  ]);
  const signalDates = new Map(signals.map((s) => [s.id, s.date]));
  const taskDates = new Map(tasks.map((t) => [t.id, t.linkedReportId ?? signalDates.get(t.linkedSignalId ?? "")]));
  const seen = new Set<string>();
  for (const audit of audits) {
    const date = audit.entityType === "signal" ? signalDates.get(audit.entityId) : taskDates.get(audit.entityId);
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const key = `${audit.entityType}:${audit.entityId}:${audit.action}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ event_id: `audit:${audit.id}`, action: audit.entityType === "signal" ? "confirm" : "task_completed", report_date: date, entity_type: audit.entityType, entity_id: audit.entityId, occurred_at: audit.createdAt.toISOString(), recorded_at: audit.createdAt.toISOString(), origin: "observed", evidence: `AuditLog:${audit.id}` });
  }
  return events;
}
