import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/server/db";
import { dailyDataRoot } from "@/server/services/dailyRecovery";

export type GlobalSearchResult = {
  id: string;
  kind: "daily_report" | "archive_report" | "signal" | "podcast" | "raw_backup";
  title: string;
  snippet: string;
  date?: string;
  href: string;
  external?: boolean;
  meta?: string;
};

export type GlobalSearchResponse = {
  query: string;
  includeRawBackups: boolean;
  results: GlobalSearchResult[];
};

const MAX_PER_BUCKET = 12;
const MAX_RAW_BACKUP_BYTES = 512_000;

function excerpt(text: string, query: string, radius = 90): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return clean.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(clean.length, idx + query.length + radius);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

export async function resolveCortexDataRoot(): Promise<string> {
  if (process.env.CORTEXOPS_DATA_ROOT) {
    return path.resolve(process.env.CORTEXOPS_DATA_ROOT);
  }
  const detected = await dailyDataRoot(process.cwd());
  if (detected !== process.cwd()) return detected;
  return "/Users/jiexinlv/CortexOps";
}

async function searchPodcasts(dataRoot: string, query: string): Promise<GlobalSearchResult[]> {
  const file = path.join(dataRoot, "state/podcasts/episodes.jsonl");
  let raw = "";
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return [];
  }
  const q = query.toLowerCase();
  const hits: GlobalSearchResult[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const ep = JSON.parse(line) as Record<string, unknown>;
      const title = String(ep.title ?? "");
      const show = String(ep.podcast_name ?? ep.show_name ?? "");
      const summary = String(ep.summary_overview ?? ep.summary_zh ?? ep.summary ?? "");
      const takeaways = Array.isArray(ep.key_takeaways) ? ep.key_takeaways.map(String).join(" ") : "";
      const haystack = `${title} ${show} ${summary} ${takeaways}`.toLowerCase();
      if (!haystack.includes(q)) continue;
      hits.push({
        id: `podcast:${String(ep.episode_id ?? ep.id ?? hits.length)}`,
        kind: "podcast",
        title: title || show,
        snippet: excerpt(summary || takeaways, query),
        date: typeof ep.published_at === "string" ? ep.published_at.slice(0, 10) : undefined,
        href: "/podcasts",
        meta: show || "Podcast"
      });
      if (hits.length >= MAX_PER_BUCKET) break;
    } catch {
      continue;
    }
  }
  return hits;
}

/**
 * Read-only search across state/daily/backups/raw-* ONLY when explicitly opted-in by the user.
 * Strictly honors ADR-001: importers never scan backups; this is read-only search.
 */
async function searchRawBackupsReadOnly(dataRoot: string, query: string): Promise<GlobalSearchResult[]> {
  const backupsDir = path.join(dataRoot, "state/daily/backups");
  let entries: string[] = [];
  try {
    entries = (await readdir(backupsDir)).filter((name) => name.startsWith("raw-")).sort().reverse();
  } catch {
    return [];
  }
  const q = query.toLowerCase();
  const hits: GlobalSearchResult[] = [];
  for (const folder of entries) {
    const folderPath = path.join(backupsDir, folder);
    let files: string[] = [];
    try {
      files = (await readdir(folderPath)).sort().reverse();
    } catch {
      continue;
    }
    for (const file of files) {
      if (!/\.(json|xml|jsonl)$/i.test(file)) continue;
      const fullPath = path.join(folderPath, file);
      try {
        const content = await readFile(fullPath, "utf8");
        const bounded = content.slice(0, MAX_RAW_BACKUP_BYTES);
        if (!bounded.toLowerCase().includes(q)) continue;
        const dateMatch = file.match(/^(\d{4}-\d{2}-\d{2})/);
        hits.push({
          id: `raw:${folder}/${file}`,
          kind: "raw_backup",
          title: `${folder}/${file}`,
          snippet: excerpt(bounded, query),
          date: dateMatch?.[1],
          href: dateMatch ? `/dashboard/today?date=${dateMatch[1]}` : "/dashboard/today",
          meta: "历史 Raw 归档 (只读)"
        });
        if (hits.length >= MAX_PER_BUCKET) return hits;
      } catch {
        continue;
      }
    }
  }
  return hits;
}

export async function runGlobalSearch(
  rawQuery: string,
  options: { includeRawBackups?: boolean; dataRoot?: string } = {}
): Promise<GlobalSearchResponse> {
  const query = rawQuery.trim();
  const includeRawBackups = Boolean(options.includeRawBackups);
  if (!query) {
    return { query: "", includeRawBackups, results: [] };
  }
  const dataRoot = options.dataRoot ?? (await resolveCortexDataRoot());
  const q = query.toLowerCase();

  const [signals, dailyReports, archiveReports, podcasts, rawBackups] = await Promise.all([
    prisma.signal.findMany({
      where: {
        stream: "daily",
        OR: [
          { title: { contains: query } },
          { aihotSummary: { contains: query } },
          { codexSummary: { contains: query } },
          { reason: { contains: query } },
          { rawJson: { contains: query } }
        ]
      },
      orderBy: [{ date: "desc" }, { sourceLine: "asc" }],
      take: MAX_PER_BUCKET
    }),
    prisma.dailyReport.findMany({
      where: { fivePartJson: { contains: query } },
      orderBy: { date: "desc" },
      take: MAX_PER_BUCKET
    }),
    prisma.archiveReport.findMany({
      where: {
        OR: [{ title: { contains: query } }, { rawMarkdown: { contains: query } }]
      },
      orderBy: { periodStart: "desc" },
      take: MAX_PER_BUCKET
    }),
    searchPodcasts(dataRoot, query),
    includeRawBackups ? searchRawBackupsReadOnly(dataRoot, query) : Promise.resolve([])
  ]);

  const results: GlobalSearchResult[] = [];

  for (const r of dailyReports) {
    results.push({
      id: `daily:${r.date}`,
      kind: "daily_report",
      title: `日报 · ${r.date}`,
      snippet: excerpt(r.fivePartJson, query),
      date: r.date,
      href: `/dashboard/today?date=${r.date}`,
      meta: "Daily Report"
    });
  }

  for (const s of signals) {
    const text = s.aihotSummary || s.codexSummary || s.reason || s.title || "";
    const isShortlist = s.readingPackStatus === "selected";
    results.push({
      id: `signal:${s.id}`,
      kind: "signal",
      title: s.title ?? "(untitled)",
      snippet: excerpt(text.toLowerCase().includes(q) ? text : s.rawJson, query),
      date: s.date ?? undefined,
      href: s.date ? `/dashboard/today?date=${s.date}` : "/dashboard/today",
      meta: `${isShortlist ? "Shortlist" : "静音层"} · ${s.finalPool ?? s.suggestedPool ?? "—"}`
    });
  }

  for (const a of archiveReports) {
    results.push({
      id: `archive:${a.id}`,
      kind: "archive_report",
      title: a.title,
      snippet: excerpt(a.rawMarkdown, query),
      date: a.periodStart ?? undefined,
      href: `/library/reports/archive/${a.id}`,
      meta: a.reportType
    });
  }

  results.push(...podcasts, ...rawBackups);
  return { query, includeRawBackups, results };
}
