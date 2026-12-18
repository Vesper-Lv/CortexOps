import type { Candidate, Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { findLegacySourceTasks, resolveCandidateSourceGroups, sourceBlocksPractice } from "@/server/services/candidateSignal";
import { prisma } from "@/server/db";
import { parseSignalRaw } from "@/server/signalRaw";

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
  suggestion: string | null;
  rationale: string;
  pendingTriage: boolean;
  taskId: string | null;
  effectivePool: string;
  candidateStatus: string | null;
};

async function rankRows(rows: Candidate[], date: string, db: Prisma.TransactionClient) {
  const { signals, groups } = await resolveCandidateSourceGroups(db, rows);
  const tasks = rows.length ? await db.task.findMany({
    where: { OR: [{ linkedCandidateId: { in: rows.map((row) => row.id) } }, { linkedSignalId: { in: Array.from(signals.values(), (signal) => signal.id) } }] },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }]
  }) : [];
  const legacyTasks = await findLegacySourceTasks(db, groups);
  const taskGroups = new Map<string, typeof tasks>();
  for (const task of tasks) {
    for (const key of [task.linkedCandidateId && `candidate:${task.linkedCandidateId}`, task.linkedSignalId && `signal:${task.linkedSignalId}`]) {
      if (!key) continue;
      const group = taskGroups.get(key) ?? [];
      group.push(task);
      taskGroups.set(key, group);
    }
  }

  for (const { signalId, task } of legacyTasks) {
    const key = `legacy:${signalId}`;
    const group = taskGroups.get(key) ?? [];
    group.push(task);
    taskGroups.set(key, group);
  }

  const ranked = rows.flatMap((row) => {
    const effectivePool = row.finalPool ?? row.poolName;
    const pool = effectivePool.trim().toLowerCase().replace(/-/g, "_");
    const signal = signals.get(row.id);
    const siblings = signal ? groups.get(signal.id) ?? [] : [];
    if (!ENGINEERING_POOLS.includes(pool) ||
        row.humanStatus === "rejected" || INELIGIBLE_STATUSES.has(row.status ?? "") ||
        (signal && sourceBlocksPractice(signal)) || siblings.some(sourceBlocksPractice)) return [];

    const raw = parseSignalRaw(row.rawJson);
    const fit = (row.practiceFit ?? raw.practiceFit)?.toLowerCase();
    if (fit !== "high" && fit !== "medium") return [];

    const syncedSource = row.recordKey.startsWith("signal-sync:") ? signal : undefined;
    const goalRaw = syncedSource ? parseSignalRaw(syncedSource.rawJson) : raw;
    const formalPractice = (syncedSource ? syncedSource.sourceName : row.sourceName) === "Daily Practice";
    const suggestion = [
      goalRaw.practiceSuggestion,
      ...(formalPractice ? [goalRaw.displaySummary, goalRaw.discoverySummary] : []),
      goalRaw.nextProofAction
    ].find((value) => value?.trim()) ?? null;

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
    const byLegacySource = signal ? taskGroups.get(`legacy:${signal.id}`) ?? [] : [];
    if ([...byCandidate, ...bySignal, ...byLegacySource].some((task) => INELIGIBLE_STATUSES.has(task.status))) return [];

    const task = byCandidate[0] ?? bySignal[0] ?? byLegacySource[0];
    const github = hosts.includes("github.com");
    const freshness = Math.max(0, 1 - (Date.parse(date) - Date.parse(publishedDate ?? sourceDate)) / (14 * 86400000)) || 0;
    const rationale = `工程池条目，练习适配度${fit === "high" ? "高" : "中等"}。${github ? "来源包含 GitHub 仓库。" : ""}`;
    const score = 0.5 * (fit === "high" ? 1 : 0.6) + 0.25 * (raw.decisionConfidence ?? 0.5) +
      0.15 * freshness + 0.1 * (github ? 1 : 0.7);
    const facts: Omit<PracticeCandidate, "version"> = {
      id: row.id,
      title: row.title ?? "工程练习",
      url,
      sourceDate,
      summary: [raw.knownFacts, raw.displaySummary, raw.discoverySummary, row.aihotSummary].find((value) => value?.trim()) ?? "",
      suggestion,
      rationale: [rationale, raw.poolRationale?.trim() || row.reason?.trim()].filter(Boolean).join(" "),
      pendingTriage: (row.humanStatus ?? "pending") === "pending",
      effectivePool,
      candidateStatus: row.status === "inbox" ? null : row.status,
      taskId: task?.id ?? null
    };
    const version = createHash("sha256").update(JSON.stringify([facts, row, signal, siblings, byCandidate, bySignal, byLegacySource])).digest("hex");
    return [{ item: { ...facts, version }, score }];
  }).sort((a, b) => b.score - a.score || b.item.sourceDate.localeCompare(a.item.sourceDate) || a.item.id.localeCompare(b.item.id))
    .map(({ item }) => item);
  return { ranked, signals };
}

export async function rankEngineeringPracticeItems(date: string, selectedId?: string): Promise<PracticeCandidate[]> {
  const aliases = ENGINEERING_POOLS.flatMap((pool) => [pool, pool.replace(/_/g, "-")]);
  const rows = await prisma.candidate.findMany({
    where: {
      AND: [
        { OR: [{ finalPool: { in: aliases } }, { finalPool: null, poolName: { in: aliases } }] },
        { OR: [{ date: null }, { date: { lte: date } }] }
      ]
    }
  });
  const { ranked, signals } = await rankRows(rows, date, prisma);
  const representatives = new Map<string, PracticeCandidate>();
  for (const item of ranked) {
    const signal = signals.get(item.id);
    const key = signal?.stream === "daily" ? `signal:${signal.id}` : `candidate:${item.id}`;
    const current = representatives.get(key);
    if (!current || item.id === selectedId || (current.id !== selectedId && current.pendingTriage && !item.pendingTriage)) {
      representatives.set(key, item);
    }
  }
  const ids = new Set(Array.from(representatives.values(), ({ id }) => id));
  return ranked.filter(({ id }) => ids.has(id));
}

export async function getEligiblePracticeCandidate(
  candidateId: string, date: string, db: Prisma.TransactionClient
): Promise<PracticeCandidate | undefined> {
  const row = await db.candidate.findUnique({ where: { id: candidateId } });
  return row ? (await rankRows([row], date, db)).ranked[0] : undefined;
}
