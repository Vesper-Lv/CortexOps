import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db";
import type { ImportRunCounts, SignalRepository } from "@/server/importers/runImport";
import type { CandidateInput, SignalInput } from "@/server/importers/recordMapper";

export function createSignalRepository(client: Pick<PrismaClient, "importRun" | "signal" | "candidate">): SignalRepository {
  return {
  async createImportRun() {
    const run = await client.importRun.create({ data: {} });
    return { id: run.id };
  },

  async upsertSignal(input: SignalInput & { importRunId: string }) {
    const { recordKey, humanStatus, finalPool, readingPackStatus, status, priority, ...rest } = input;
    await client.signal.upsert({
      where: { recordKey },
      create: { recordKey, humanStatus, finalPool, readingPackStatus, status, priority, ...rest },
      update: { ...rest }
    });
  },

  async upsertCandidate(input: CandidateInput & { importRunId: string }) {
    const { recordKey, humanStatus, finalPool, readingPackStatus, status, priority, ...rest } = input;
    await client.candidate.upsert({
      where: { recordKey },
      create: { recordKey, humanStatus, finalPool, readingPackStatus, status, priority, ...rest },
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
