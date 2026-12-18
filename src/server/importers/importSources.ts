import { readdir } from "node:fs/promises";
import path from "node:path";
import type { ImportSource } from "@/server/importers/runImport";
import { dailyDataRoot, publishedPair, readState } from "@/server/services/dailyRecovery";

export async function listBySuffix(dir: string, suffix: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries.filter((f) => f.endsWith(suffix)).map((f) => path.join(dir, f)).sort();
  } catch {
    return [];
  }
}

export async function listDailyReportFiles(): Promise<string[]> {
  return listLegacyDailyFiles("-report.md");
}

// Managed pairs are imported together in a transaction, never by the legacy importer/exporter.
export async function listLegacyDailyFiles(suffix: string, root = process.cwd()): Promise<string[]> {
  const files = await listBySuffix(path.join(root, "state/daily/active"), suffix);
  const dataRoot = await dailyDataRoot(root);
  const legacy: string[] = [];
  for (const file of files) {
    const date = path.basename(file).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (await readState(path.join(dataRoot, `state/daily/jobs/${date}.json`)) !== null) continue;
    const pair = await publishedPair(dataRoot, date);
    if (!pair.managed) legacy.push(path.relative(root, file));
  }
  return legacy;
}

export async function listWeeklyReportFiles(): Promise<string[]> {
  return listBySuffix("state/weekly", ".md");
}

export async function listMonthlyReportFiles(): Promise<string[]> {
  return listBySuffix("state/monthly", ".md");
}

// 单一事实来源：CLI 与 API 路由都用它构建优先导入的文件列表，避免逻辑漂移。
export async function buildDefaultSources(): Promise<ImportSource[]> {
  const dailyFiles = await listLegacyDailyFiles("-links.jsonl");
  const poolFiles = await listBySuffix("pools", ".jsonl");

  return [
    { stream: "daily", files: dailyFiles.map((p) => ({ path: p })) },
    { stream: "memory", files: [{ path: "state/memory/ai-pm-7d.jsonl" }] },
    {
      stream: "pool",
      files: poolFiles.map((p) => ({ path: p, poolName: path.basename(p, ".jsonl") }))
    }
  ];
}
