import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/server/db";
import { dailyDataRoot } from "@/server/services/dailyRecovery";
import { parseSignalRaw } from "@/server/signalRaw";

export type GlobalSearchResult = {
  id: string;
  kind: "signal" | "podcast" | "archive_report" | "raw_backup";
  title: string;
  snippet: string;
  date?: string;
  href: string;
  badges: string[];
  meta?: string;
};

export type GlobalSearchResponse = {
  query: string;
  includeRawBackups: boolean;
  results: GlobalSearchResult[];
};

const MAX_PER_BUCKET = 15;
const MAX_RAW_BACKUP_BYTES = 512_000;

export function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function excerptAroundMatch(text: string, query: string, before = 55, after = 95): string {
  const clean = stripMarkdown(text);
  if (!clean) return "";
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return clean.slice(0, before + after);
  const start = Math.max(0, idx - before);
  const end = Math.min(clean.length, idx + query.length + after);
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
      const takeaways = Array.isArray(ep.key_takeaways) ? ep.key_takeaways.map(String).join(" · ") : "";
      const candidates = [summary, takeaways, title, show];
      const matchedField = candidates.find((c) => c.toLowerCase().includes(q));
      if (!matchedField) continue;
      hits.push({
        id: `podcast:${String(ep.episode_id ?? ep.id ?? hits.length)}`,
        kind: "podcast",
        title: title || show,
        snippet: excerptAroundMatch(matchedField, query),
        date: typeof ep.published_at === "string" ? ep.published_at.slice(0, 10) : undefined,
        href: "/podcasts",
        badges: ["Podcast"],
        meta: show || undefined
      });
      if (hits.length >= MAX_PER_BUCKET) break;
    } catch {
      continue;
    }
  }
  return hits;
}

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
          snippet: excerptAroundMatch(bounded, query),
          date: dateMatch?.[1],
          href: dateMatch ? `/dashboard/today?date=${dateMatch[1]}` : "/dashboard/today",
          badges: ["历史 Raw"],
          meta: "只读归档"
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

  // Fetch recent daily signals and archive reports cleanly; filter in JS against clean
  // semantic fields (title, summary, priorityRationale, focusDirection, tags) so raw HTML /
  // GitHub file trees in extracted_text never pollute default search results.
  const [candidateSignals, allArchives, podcasts, rawBackups] = await Promise.all([
    prisma.signal.findMany({
      where: {
        stream: "daily",
        OR: includeRawBackups
          ? [
              { title: { contains: query } },
              { aihotSummary: { contains: query } },
              { codexSummary: { contains: query } },
              { reason: { contains: query } },
              { rawJson: { contains: query } }
            ]
          : [
              { title: { contains: query } },
              { aihotSummary: { contains: query } },
              { codexSummary: { contains: query } },
              { reason: { contains: query } },
              { rawJson: { contains: query } }
            ]
      },
      orderBy: [{ date: "desc" }, { sourceLine: "asc" }],
      take: 80
    }),
    prisma.archiveReport.findMany({
      where: { reportType: { in: ["weekly", "monthly", "paper_radar"] } },
      orderBy: { periodStart: "desc" },
      take: 40
    }),
    searchPodcasts(dataRoot, query),
    includeRawBackups ? searchRawBackupsReadOnly(dataRoot, query) : Promise.resolve([])
  ]);

  const weeklyMarkdowns = allArchives.filter((a) => a.reportType === "weekly").map((a) => a.rawMarkdown.toLowerCase());
  const monthlyMarkdowns = allArchives.filter((a) => a.reportType === "monthly").map((a) => a.rawMarkdown.toLowerCase());

  const results: GlobalSearchResult[] = [];
  let signalCount = 0;

  for (const s of candidateSignals) {
    const raw = parseSignalRaw(s.rawJson);
    const title = s.title ?? "";
    const summary = raw.displaySummary || s.aihotSummary || raw.discoverySummary || s.codexSummary || "";
    const rationale = raw.priorityRationale || s.reason || "";
    const focus = raw.focusDirection || "";
    const tags = (raw.contentTags ?? []).join(" ");
    const cleanFields = [title, summary, rationale, focus, tags];

    const matchedClean = cleanFields.find((f) => f.toLowerCase().includes(q));
    if (!matchedClean) {
      // Skip raw HTML / file-tree noise unless user explicitly opted into deep penetration search
      if (!includeRawBackups) continue;
    }

    const snippetSource =
      summary.toLowerCase().includes(q)
        ? summary
        : rationale.toLowerCase().includes(q)
          ? rationale
          : focus.toLowerCase().includes(q)
            ? focus
            : tags.toLowerCase().includes(q)
              ? `标签：${tags} · ${summary}`
              : summary || rationale || (includeRawBackups ? s.rawJson : title);

    const isSelected = s.readingPackStatus === "selected";
    const badges = [isSelected ? "Daily Report" : "Daily 静音层"];

    // Cross-annotate if this signal is also cited in any weekly or monthly report
    const urlLower = (s.originalUrl ?? "").toLowerCase();
    const titleLower = title.toLowerCase();
    const inWeekly = weeklyMarkdowns.some(
      (md) => (urlLower.length > 10 && md.includes(urlLower)) || (titleLower.length > 8 && md.includes(titleLower))
    );
    const inMonthly = monthlyMarkdowns.some(
      (md) => (urlLower.length > 10 && md.includes(urlLower)) || (titleLower.length > 8 && md.includes(titleLower))
    );
    if (inWeekly) badges.push("周报");
    if (inMonthly) badges.push("月报");

    results.push({
      id: `signal:${s.id}`,
      kind: "signal",
      title: title || "(untitled)",
      snippet: excerptAroundMatch(snippetSource, query),
      date: s.date ?? undefined,
      href: s.date ? `/dashboard/today?date=${s.date}` : "/dashboard/today",
      badges,
      meta: s.finalPool ?? s.suggestedPool ?? undefined
    });
    signalCount += 1;
    if (signalCount >= MAX_PER_BUCKET) break;
  }

  // Include weekly / monthly archive hits (not daily report duplicates)
  let archiveCount = 0;
  for (const a of allArchives) {
    if (!a.title.toLowerCase().includes(q) && !a.rawMarkdown.toLowerCase().includes(q)) continue;
    const typeBadge =
      a.reportType === "weekly"
        ? "周报"
        : a.reportType === "monthly"
          ? "月报"
          : "论文雷达";
    const href =
      a.reportType === "weekly"
        ? `/dashboard/weekly?id=${a.id}`
        : a.reportType === "monthly"
          ? `/dashboard/monthly?id=${a.id}`
          : `/library/reports/archive/${a.id}`;
    results.push({
      id: `archive:${a.id}`,
      kind: "archive_report",
      title: a.title,
      snippet: excerptAroundMatch(a.rawMarkdown, query),
      date: a.periodStart ?? undefined,
      href,
      badges: [typeBadge]
    });
    archiveCount += 1;
    if (archiveCount >= 6) break;
  }

  results.push(...podcasts, ...rawBackups);
  return { query, includeRawBackups, results };
}
