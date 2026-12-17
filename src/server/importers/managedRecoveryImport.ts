import type { PrismaClient } from "@prisma/client";
import { nextSignalVersion } from "@/server/signalVersion";
import { parseDailyReportMarkdown } from "@/server/importers/dailyReportParser";
import { parseJsonlContent } from "@/server/importers/jsonlParser";
import { mapToSignal } from "@/server/importers/recordMapper";
import { createSignalRepository } from "@/server/importers/prismaSignalRepository";
import { publishedPair, readRecoveryOverview } from "@/server/services/dailyRecovery";

export async function importRecoveryDate(root: string, date: string, client: PrismaClient) {
  const pair = await publishedPair(root, date);
  if (!pair.managed) throw new Error("Missing managed publication marker");
  const parsed = parseJsonlContent(pair.links);
  if (parsed.errors.length || !parsed.parsed.length) throw new Error("Invalid or empty publication JSONL");
  const ids = new Set<string>();
  for (const row of parsed.parsed) {
    if (row.value.date !== date || typeof row.value.id !== "string" || !row.value.id || ids.has(row.value.id)) throw new Error("Invalid publication JSONL date/id");
    ids.add(row.value.id);
  }
  const { fivePart, practices } = parseDailyReportMarkdown(pair.report);
  if (fivePart.some((section) => !section.content.trim())) throw new Error("Incomplete five-part report");
  const sourceFile = `state/daily/active/${date}-links.jsonl`;
  await client.$transaction(async (tx) => {
    const repo = createSignalRepository(tx);
    const run = await repo.createImportRun();
    // Retain old rows and their human/task history without presenting them as this revision.
    const superseded = await tx.signal.findMany({
      where: { stream: "daily", date, recordKey: { notIn: [...ids].map((id) => `daily:${id}`) } },
      select: { id: true, updatedAt: true }
    });
    for (const signal of superseded) {
      await tx.signal.update({
        where: { id: signal.id },
        data: { stream: "daily_revision", updatedAt: nextSignalVersion(signal.updatedAt) }
      });
    }
    for (const row of parsed.parsed) {
      await repo.upsertSignal({ ...mapToSignal(row, { stream: "daily", sourceFile }), importRunId: run.id });
    }
    const data = { fivePartJson: JSON.stringify(fivePart), practicesJson: JSON.stringify(practices), sourceFile: `state/daily/active/${date}-report.md`, importRunId: run.id };
    await tx.dailyReport.upsert({ where: { date }, create: { date, ...data }, update: data });
    await repo.finishImportRun(run.id, { status: "success", filesScanned: 2, linesTotal: parsed.parsed.length, importedSignals: parsed.parsed.length, importedCandidates: 0, skipped: 0, errors: 0, notes: `recovery revision ${pair.revision}` });
    const current = await publishedPair(root, date);
    if (current.revision !== pair.revision || current.links_sha256 !== pair.links_sha256 || current.report_sha256 !== pair.report_sha256) throw new Error("Changed publication during import");
  });
  return { date, revision: pair.revision, links_sha256: pair.links_sha256, report_sha256: pair.report_sha256, importedSignals: parsed.parsed.length, errors: [] };
}

export async function importManagedDays(root: string, client: PrismaClient) {
  const overview = await readRecoveryOverview(root);
  const { jobs } = overview;
  const imported: string[] = [], errors: { date: string; error: string }[] = overview.errors.map((error) => ({ date: "unknown", error }));
  for (const job of jobs.filter((j) => j.report.status === "published")) {
    try { await importRecoveryDate(root, job.date, client); imported.push(job.date); }
    catch (e) { errors.push({ date: job.date, error: e instanceof Error ? e.message : "import failed" }); }
  }
  return { imported, errors };
}
