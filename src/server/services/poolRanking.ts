import type { Candidate, Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { parseSignalRaw, pickSummary } from "@/server/signalRaw";

const ENGINEERING_POOLS = ["engineering", "demo_replication", "engineering_learning", "knowledge_gap", "personal_work"];
const INELIGIBLE_STATUSES = new Set(["done", "archived", "dropped", "rejected"]);
const shanghaiDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

export type PracticeCandidate = {
  id: string;
  version: string;
  title: string;
  url: string;
  sourceDate: string;
  summary: string;
  suggestion: string;
  rationale: string;
  pendingTriage: boolean;
  taskId: string | null;
  effectivePool: string;
  candidateStatus: string | null;
};

export function candidateSignalKey(recordKey: string): string | null {
  return recordKey.startsWith("signal-sync:") ? recordKey.slice("signal-sync:".length) : null;
}

async function rankRows(rows: Candidate[], date: string, db: Prisma.TransactionClient) {
  const signalKeys = rows.flatMap((row) => candidateSignalKey(row.recordKey) ?? []);
  const signals = signalKeys.length ? await db.signal.findMany({
    where: { recordKey: { in: signalKeys } },
    select: { recordKey: true, id: true, date: true, finalPool: true, humanStatus: true, status: true }
  }) : [];
  const signalsByKey = new Map(signals.map((signal) => [signal.recordKey, signal]));
  const tasks = rows.length ? await db.task.findMany({
    where: { OR: [{ linkedCandidateId: { in: rows.map((row) => row.id) } }, { linkedSignalId: { in: signals.map((signal) => signal.id) } }] },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, linkedCandidateId: true, linkedSignalId: true, status: true }
  }) : [];
  const taskGroups = new Map<string, typeof tasks>();
  for (const task of tasks) {
    for (const key of [task.linkedCandidateId && `candidate:${task.linkedCandidateId}`, task.linkedSignalId && `signal:${task.linkedSignalId}`]) {
      if (!key) continue;
      const group = taskGroups.get(key) ?? [];
      group.push(task);
      taskGroups.set(key, group);
    }
  }

  return rows.flatMap((row) => {
    const effectivePool = row.finalPool ?? row.poolName;
    const pool = effectivePool.trim().toLowerCase().replace(/-/g, "_");
    const signal = signalsByKey.get(candidateSignalKey(row.recordKey) ?? "");
    if (!ENGINEERING_POOLS.includes(pool) ||
        row.humanStatus === "rejected" || INELIGIBLE_STATUSES.has(row.status ?? "") ||
        signal?.humanStatus === "rejected" || INELIGIBLE_STATUSES.has(signal?.status ?? "") ||
        (signal?.humanStatus && signal.humanStatus !== "pending" &&
          ["archive", "drop", "reject"].includes(signal.finalPool ?? ""))) return [];

    const raw = parseSignalRaw(row.rawJson);
    const fit = (row.practiceFit ?? raw.practiceFit)?.toLowerCase();
    const suggestion = row.reason?.trim();
    if ((fit !== "high" && fit !== "medium") || !suggestion) return [];

    const urls = [row.originalUrl, row.sourceUrl].filter((url): url is string => Boolean(url));
    const url = urls.find((value) => /^https?:\/\//i.test(value)) ?? "";
    const hosts = urls.map((value) => URL.canParse(value) ? new URL(value).hostname.toLowerCase() : "");
    if ([raw.sourceType, row.category].some((type) => /^(paper|arxiv)(?:[_-]|$)/i.test(type ?? "")) ||
        hosts.some((host) => host === "arxiv.org" || host.endsWith(".arxiv.org"))) return [];

    const published = Date.parse(row.publishedAt ?? raw.publishedAt ?? "");
    const publishedDate = Number.isFinite(published) ? shanghaiDate.format(published) : undefined;
    const sourceDate = row.date ?? signal?.date ?? raw.date ?? publishedDate;
    if (!sourceDate || [row.date, signal?.date, raw.date, publishedDate].some((value) => value && value > date)) return [];

    const byCandidate = taskGroups.get(`candidate:${row.id}`) ?? [];
    const bySignal = signal ? taskGroups.get(`signal:${signal.id}`) ?? [] : [];
    if ([...byCandidate, ...bySignal].some((task) => INELIGIBLE_STATUSES.has(task.status))) return [];

    const github = hosts.includes("github.com");
    const freshness = Math.max(0, 1 - (Date.parse(date) - Date.parse(publishedDate ?? sourceDate)) / (14 * 86400000)) || 0;
    const rationale = `工程池条目，练习适配度${fit === "high" ? "高" : "中等"}。${github ? "可从 GitHub 仓库入手。" : ""}`;
    const score = 0.5 * (fit === "high" ? 1 : 0.6) + 0.25 * (raw.decisionConfidence ?? 0.5) +
      0.15 * freshness + 0.1 * (github ? 1 : 0.7);
    const item: PracticeCandidate = {
      id: row.id,
      version: row.updatedAt.toISOString(),
      title: row.title ?? "工程练习",
      url,
      sourceDate,
      summary: raw.knownFacts || pickSummary(raw, row.aihotSummary, null),
      suggestion,
      rationale: raw.poolRationale ? `${rationale}${raw.poolRationale}` : rationale,
      pendingTriage: (row.humanStatus ?? "pending") === "pending",
      effectivePool,
      candidateStatus: row.status === "inbox" ? null : row.status,
      taskId: byCandidate[0]?.id ?? bySignal[0]?.id ?? null
    };
    return [{ item, score }];
  }).sort((a, b) => b.score - a.score || b.item.sourceDate.localeCompare(a.item.sourceDate) || a.item.id.localeCompare(b.item.id))
    .map(({ item }) => item);
}

export async function rankEngineeringPracticeItems(date: string): Promise<PracticeCandidate[]> {
  const aliases = ENGINEERING_POOLS.flatMap((pool) => [pool, pool.replace(/_/g, "-")]);
  const rows = await prisma.candidate.findMany({
    where: {
      AND: [
        { OR: [{ finalPool: { in: aliases } }, { finalPool: null, poolName: { in: aliases } }] },
        { OR: [{ date: null }, { date: { lte: date } }] }
      ]
    }
  });
  return rankRows(rows, date, prisma);
}

export async function getEligiblePracticeCandidate(
  candidateId: string, date: string, db: Prisma.TransactionClient
): Promise<PracticeCandidate | undefined> {
  const row = await db.candidate.findUnique({ where: { id: candidateId } });
  return row ? (await rankRows([row], date, db))[0] : undefined;
}
