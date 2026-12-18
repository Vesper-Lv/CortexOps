import type { Prisma, Signal } from "@prisma/client";
import { prisma } from "@/server/db";
import { nextSignalVersion } from "@/server/signalVersion";
import { syncSignalToCandidate } from "@/server/services/candidateSync";
import { assertValidPool } from "@/shared/poolOptions";
import { computeStatusOnFinalize } from "@/shared/signalStatus";
import { validDate } from "@/server/services/dailyRecovery";

export class DailyReadingError extends Error {
  constructor(
    readonly code: "invalid_date" | "invalid_scope" | "invalid_membership" | "stale_review",
    message: string
  ) {
    super(message);
    this.name = "DailyReadingError";
  }
}

function validateReadingDate(date: string) {
  try {
    validDate(typeof date === "string" ? date : "");
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "Invalid calendar date") throw error;
    throw new DailyReadingError("invalid_date", error.message);
  }
}

export type DraftState = {
  finalPool: string | null;
  priority: string | null;
  readingPackStatus: string | null;
};

export type DraftAction =
  | { type: "set_pool"; pool: string }
  | { type: "set_priority"; priority: string }
  | { type: "toggle_reading_pack" }
  | { type: "set_reading_pack"; selected: boolean };

export type FinalizeInput = {
  suggestedPool: string | null;
  finalPool: string | null;
  priority: string | null;
  initialPriority: string | null;
  readingPackStatus: string | null;
  initialReadingPackStatus: string | null;
};

function draftActionName(action: DraftAction): string {
  switch (action.type) {
    case "set_pool":
      return "draft_set_pool";
    case "set_priority":
      return "draft_set_priority";
    case "toggle_reading_pack":
      return "draft_toggle_reading_pack";
    case "set_reading_pack":
      return "draft_set_reading_pack";
  }
}

export function applyDraftAction(state: DraftState, action: DraftAction): DraftState {
  switch (action.type) {
    case "set_pool":
      return { ...state, finalPool: action.pool };
    case "set_priority":
      return { ...state, priority: action.priority };
    case "set_reading_pack":
      return { ...state, readingPackStatus: action.selected ? "selected" : "not_selected" };
    case "toggle_reading_pack":
      return {
        ...state,
        readingPackStatus: state.readingPackStatus === "selected" ? "not_selected" : "selected"
      };
  }
}

export function computeHumanStatusOnFinalize(input: FinalizeInput): "confirmed" | "changed" {
  const effectivePool = input.finalPool ?? input.suggestedPool;
  const poolChanged = effectivePool !== input.suggestedPool;
  const priorityChanged = input.priority !== input.initialPriority;
  const packChanged = input.readingPackStatus !== input.initialReadingPackStatus;

  return poolChanged || priorityChanged || packChanged ? "changed" : "confirmed";
}

export function extractInitialFromRaw(rawJson: string): {
  priority: string | null;
  readingPackStatus: string | null;
} {
  try {
    const obj = JSON.parse(rawJson) as Record<string, unknown>;
    return {
      priority: typeof obj.priority === "string" ? obj.priority : null,
      readingPackStatus:
        typeof obj.reading_pack_status === "string" ? obj.reading_pack_status : null
    };
  } catch {
    return { priority: null, readingPackStatus: null };
  }
}

function requireScope(signals: Signal[], ids: string[], date?: string) {
  if (date === undefined && signals.length !== ids.length) throw new Error(`signal not found: ${ids.join(", ")}`);
  if (signals.length !== ids.length || signals.some((signal) => date !== undefined && (signal.date !== date || signal.stream !== "daily"))) {
    throw new DailyReadingError("invalid_scope", "Every signal must belong to the target report date");
  }
}

async function reviewTransaction<T>(
  requestedIds: string[],
  date: string | undefined,
  work: (tx: Prisma.TransactionClient, signals: Signal[]) => Promise<T>
): Promise<T> {
  const ids = [...new Set(requestedIds)];
  if (ids.length === 0) throw new DailyReadingError("invalid_scope", "Choose at least one reviewed signal");
  requireScope(await prisma.signal.findMany({ where: { id: { in: ids } } }), ids, date);
  return prisma.$transaction(async (tx) => {
    // Acquire SQLite's write lock before reading mutable state. Concurrent retries
    // then observe committed edits and cannot duplicate their audits or syncs.
    await tx.$executeRaw`UPDATE "Signal" SET "id" = "id" WHERE "id" = ${ids[0]}`;
    const signals = await tx.signal.findMany({ where: { id: { in: ids } } });
    requireScope(signals, ids, date);
    return work(tx, signals);
  });
}

async function writeDraft(tx: Prisma.TransactionClient, signal: Signal, action: DraftAction) {
  const before: DraftState = {
    finalPool: signal.finalPool,
    priority: signal.priority,
    readingPackStatus: signal.readingPackStatus
  };
  const after = applyDraftAction(before, action);
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await tx.signal.update({
    where: { id: signal.id },
    data: { ...after, humanStatus: "pending", updatedAt: nextSignalVersion(signal.updatedAt) }
  });
  await tx.auditLog.create({
    data: {
      entityType: "signal",
      entityId: signal.id,
      action: draftActionName(action),
      fromValue: JSON.stringify(before),
      toValue: JSON.stringify(after)
    }
  });
}

export async function draftSignalEdit(signalId: string, action: DraftAction): Promise<void> {
  if (action.type === "set_pool") assertValidPool(action.pool);
  await reviewTransaction([signalId], undefined, async (tx, signals) => {
    await writeDraft(tx, signals[0], action);
  });
}

export async function setDailyReadingMembership(
  date: string,
  signalIds: string[],
  desiredState: "selected" | "not_selected"
): Promise<void> {
  validateReadingDate(date);
  if (desiredState !== "selected" && desiredState !== "not_selected") {
    throw new DailyReadingError("invalid_membership", "Invalid reading membership");
  }
  await reviewTransaction(signalIds, date, async (tx, signals) => {
    for (const signal of signals) {
      await writeDraft(tx, signal, { type: "set_reading_pack", selected: desiredState === "selected" });
    }
  });
}

async function finalizeInTransaction(tx: Prisma.TransactionClient, signal: Signal): Promise<boolean> {
  if ((signal.humanStatus ?? "pending") !== "pending") return false;
  const initial = extractInitialFromRaw(signal.rawJson);
  const effectiveFinalPool = signal.finalPool ?? signal.suggestedPool;
  const humanStatus = computeHumanStatusOnFinalize({
    suggestedPool: signal.suggestedPool,
    finalPool: effectiveFinalPool,
    priority: signal.priority,
    initialPriority: initial.priority,
    readingPackStatus: signal.readingPackStatus,
    initialReadingPackStatus: initial.readingPackStatus
  });
  const status = computeStatusOnFinalize(effectiveFinalPool);
  const before = { humanStatus: signal.humanStatus ?? "pending", finalPool: signal.finalPool, status: signal.status };
  const after = { humanStatus, finalPool: effectiveFinalPool, status };
  await tx.signal.update({ where: { id: signal.id }, data: { ...after, updatedAt: nextSignalVersion(signal.updatedAt) } });
  await tx.auditLog.create({
    data: { entityType: "signal", entityId: signal.id, action: "finalize", fromValue: JSON.stringify(before), toValue: JSON.stringify(after) }
  });
  await syncSignalToCandidate(signal.id, tx);
  return true;
}

export async function finalizeSignal(signalId: string): Promise<void> {
  await reviewTransaction([signalId], undefined, async (tx, signals) => {
    await finalizeInTransaction(tx, signals[0]);
  });
}

export async function finalizeReviewedSignals(
  date: string,
  signalIds: string[],
  expectedVersions?: Record<string, string>
): Promise<number> {
  validateReadingDate(date);
  return reviewTransaction(signalIds, date, async (tx, signals) => {
    const changedSinceReview = expectedVersions && signals.some((signal) =>
      (signal.humanStatus ?? "pending") === "pending"
      && expectedVersions[signal.id] !== signal.updatedAt.toISOString()
    );
    if (changedSinceReview) {
      throw new DailyReadingError("stale_review", "条目已更新，请刷新并重新审阅本次确认范围。");
    }
    let confirmed = 0;
    for (const signal of signals) {
      if (await finalizeInTransaction(tx, signal)) confirmed += 1;
    }
    return confirmed;
  });
}

export async function finalizeAllPending(date: string): Promise<number> {
  const pending = await prisma.signal.findMany({
    where: { stream: "daily", date, humanStatus: "pending" },
    select: { id: true }
  });

  for (const { id } of pending) {
    await finalizeSignal(id);
  }

  return pending.length;
}
