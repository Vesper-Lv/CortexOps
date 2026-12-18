import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db";
import { SignalImportConflict, type ImportRunCounts, type SignalRepository } from "@/server/importers/runImport";
import type { CandidateInput, SignalInput } from "@/server/importers/recordMapper";
import { nextSignalVersion } from "@/server/signalVersion";
import { parseSignalRaw } from "@/server/signalRaw";

export function createSignalRepository(client: Pick<PrismaClient, "importRun" | "signal" | "candidate" | "auditLog">): SignalRepository {
  return {
  async createImportRun() {
    const run = await client.importRun.create({ data: {} });
    return { id: run.id };
  },

  async upsertSignal(input: SignalInput & { importRunId: string }) {
    const { recordKey, humanStatus, finalPool, readingPackStatus, status, priority, ...rest } = input;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const previous = await client.signal.findUnique({ where: { recordKey } });
      if (!previous) {
        try {
          await client.signal.create({
            data: { recordKey, humanStatus, finalPool, readingPackStatus, status, priority, ...rest }
          });
          return;
        } catch (error) {
          if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
          // Another import inserted the row. Read its evidence before deciding ownership.
          continue;
        }
      }

      const oldAI = parseSignalRaw(previous.rawJson);
      const matchesPreviousAI = (previous.humanStatus ?? "pending") === "pending"
        && previous.priority === (oldAI.aiPriority ?? null)
        && previous.readingPackStatus === (oldAI.aiReadingPackStatus ?? null)
        && previous.finalPool === (oldAI.aiFinalPool ?? null);
      const humanAudit = matchesPreviousAI
        ? await client.auditLog.findFirst({ where: { entityType: "signal", entityId: previous.id }, select: { id: true } })
        : null;
      const refreshAI = matchesPreviousAI && !humanAudit && previous.rawJson !== input.rawJson;
      const refreshed = await client.signal.updateMany({
        where: { id: previous.id, updatedAt: previous.updatedAt, rawJson: previous.rawJson },
        data: {
          ...rest,
          ...(refreshAI ? { priority, readingPackStatus, finalPool } : {}),
          updatedAt: nextSignalVersion(previous.updatedAt)
        }
      });
      if (refreshed.count > 0) return;
      // Ownership can change after either a competing import or a human edit.
    }
    throw new SignalImportConflict("Signal changed during import");
  },

  async upsertCandidate(input: CandidateInput & { importRunId: string }) {
    const { recordKey, humanStatus, finalPool, readingPackStatus, status, priority, reason, ...rest } = input;
    const previous = await client.candidate.findUnique({ where: { recordKey } });
    const reasonEdit = previous ? await client.auditLog.findFirst({
      where: { entityType: "candidate", entityId: previous.id, action: "change_reason" },
      select: { id: true }
    }) : null;
    if (previous && !reasonEdit) {
      const refreshed = await client.candidate.updateMany({
        where: { id: previous.id, updatedAt: previous.updatedAt },
        data: { ...rest, reason }
      });
      if (refreshed.count > 0) return;
    }
    await client.candidate.upsert({
      where: { recordKey },
      create: { recordKey, humanStatus, finalPool, readingPackStatus, status, priority, reason, ...rest },
      update: { ...rest }
    });
  },

  async finishImportRun(id: string, counts: ImportRunCounts) {
    await client.importRun.update({
      where: { id },
      data: {
        finishedAt: new Date(),
        status: counts.status,
        filesScanned: counts.filesScanned,
        linesTotal: counts.linesTotal,
        importedSignals: counts.importedSignals,
        importedCandidates: counts.importedCandidates,
        skipped: counts.skipped,
        errors: counts.errors,
        notes: counts.notes
      }
    });
  }
  };
}

export const prismaSignalRepository = createSignalRepository(prisma);
