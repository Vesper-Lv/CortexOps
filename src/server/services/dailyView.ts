import { prisma } from "@/server/db";
import { parseSignalRaw, pickSummary } from "@/server/signalRaw";

export type SignalLike = {
  id?: string;
  title: string | null;
  sourceName?: string | null;
  originalUrl: string | null;
  sourceUrl: string | null;
  priority: string | null;
  suggestedPool: string | null;
  finalPool: string | null;
  readingPackStatus: string | null;
  aihotSummary: string | null;
  reason: string | null;
  rawJson: string;
  humanStatus?: string | null;
  updatedAt?: Date;
};

export type SourceBucket = "x" | "industry" | "open_source";

export type SignalView = {
  id?: string;
  title: string;
  url: string;
  sourceName: string;
  sourceBucket: SourceBucket;
  triageLayer: "shortlist" | "muted";
  priority: string;
  pool: string;
  summary: string;
  readReason?: string;
  focusDirection?: string;
  knownFacts?: string;
  openQuestions?: string;
  priorityRationale?: string;
  poolRationale?: string;
  contentTags?: string[];
  isKnowledgeGap: boolean;
  aiReadingPackStatus: string;
  humanStatus: string;
  metadataPending: boolean;
  sourceStatus: string;
  sourceReason?: string;
  sourceCheckedAt?: string;
  historicalLimitation?: string;
  exclusionReason?: string;
  reviewVersion?: string;
};

export type DailyReadingView = {
  readingPack: SignalView[];
  candidates: SignalView[];
  selectedCount: number;
  aiSelectedCount: number;
  collectedCount: number;
  sourceVerifiedCount: number;
  pendingMetadataCount: number;
  candidateCount: number;
  remainingCount: number;
};

function inferSourceBucket(sourceName: string, url: string): SourceBucket {
  const lower = `${sourceName} ${url}`.toLowerCase();
  if (lower.includes("x.com/") || lower.includes("twitter.com/") || sourceName.startsWith("X (") || sourceName === "X") {
    return "x";
  }
  if (lower.includes("github.com") || lower.includes("arxiv.org") || sourceName === "GitHub" || sourceName === "arXiv") {
    return "open_source";
  }
  return "industry";
}

function toView(s: SignalLike): SignalView {
  const raw = parseSignalRaw(s.rawJson);
  const pool = s.finalPool ?? s.suggestedPool ?? "";
  const url = s.originalUrl ?? s.sourceUrl ?? "";
  const sourceName = s.sourceName ?? (url.includes("github.com") ? "GitHub" : url.includes("arxiv.org") ? "arXiv" : "AIhot");
  return {
    ...(s.id ? { id: s.id } : {}),
    title: s.title ?? "(untitled)",
    url,
    sourceName,
    sourceBucket: inferSourceBucket(sourceName, url),
    triageLayer: s.readingPackStatus === "selected" ? "shortlist" : "muted",
    priority: s.priority ?? "",
    pool,
    summary: pickSummary(raw, s.aihotSummary, s.reason),
    readReason: raw.readReason,
    focusDirection: raw.focusDirection,
    knownFacts: raw.knownFacts,
    openQuestions: raw.openQuestions,
    priorityRationale: raw.priorityRationale,
    poolRationale: raw.poolRationale,
    contentTags: raw.contentTags,
    isKnowledgeGap: pool === "knowledge_gap",
    aiReadingPackStatus: raw.aiReadingPackStatus ?? "unknown",
    humanStatus: s.humanStatus ?? "pending",
    reviewVersion: s.updatedAt?.toISOString(),
    metadataPending: raw.metadataStatus === "pending" || raw.summaryStatus === "pending_metadata",
    sourceStatus: raw.sourceStatus ?? "unverified",
    sourceReason: raw.sourceReason,
    sourceCheckedAt: raw.sourceCheckedAt,
    historicalLimitation: raw.historicalLimitation,
    exclusionReason: raw.exclusionReason || raw.priorityRationale || raw.readReason || s.reason || undefined
  };
}

export function buildReadingView(signals: SignalLike[]): DailyReadingView {
  const readingPack = signals.filter((s) => s.readingPackStatus === "selected").map(toView);
  const candidates = signals.filter((s) => s.readingPackStatus === "candidate").map(toView);
  const remainingCount = signals.filter((s) => s.readingPackStatus !== "selected").length;
  return {
    readingPack,
    candidates,
    selectedCount: readingPack.length,
    aiSelectedCount: signals.filter((s) => parseSignalRaw(s.rawJson).aiReadingPackStatus === "selected").length,
    collectedCount: signals.length,
    sourceVerifiedCount: signals.filter((s) => parseSignalRaw(s.rawJson).sourceStatus === "verified_content").length,
    pendingMetadataCount: signals.filter((s) => {
      const raw = parseSignalRaw(s.rawJson);
      return raw.metadataStatus === "pending" || raw.summaryStatus === "pending_metadata";
    }).length,
    candidateCount: candidates.length,
    remainingCount
  };
}

export function getRemainingLinks(signals: SignalLike[]): SignalView[] {
  return signals
    .filter((s) => s.readingPackStatus !== "selected")
    .map(toView);
}

export async function getLatestDailyDate(): Promise<string | null> {
  const row = await prisma.signal.findFirst({
    where: { stream: "daily" },
    orderBy: { date: "desc" },
    select: { date: true }
  });
  return row?.date ?? null;
}

export async function getDailyReadingView(date?: string): Promise<{ date: string; view: DailyReadingView } | null> {
  const targetDate = date ?? (await getLatestDailyDate());
  if (!targetDate) return null;
  const signals = await prisma.signal.findMany({
    where: { stream: "daily", date: targetDate },
    orderBy: [{ priority: "asc" }, { sourceLine: "asc" }]
  });
  return { date: targetDate, view: buildReadingView(signals) };
}

export async function getAdjacentDailyDates(
  date: string
): Promise<{ prevDate: string | null; nextDate: string | null; availableDates: string[] }> {
  const rows = await prisma.signal.findMany({
    where: { stream: "daily", date: { not: null } },
    distinct: ["date"],
    orderBy: { date: "asc" },
    select: { date: true }
  });
  const availableDates = rows.map((r) => r.date).filter((d): d is string => Boolean(d));
  const idx = availableDates.indexOf(date);
  return {
    prevDate: idx > 0 ? availableDates[idx - 1] : null,
    nextDate: idx >= 0 && idx < availableDates.length - 1 ? availableDates[idx + 1] : null,
    availableDates
  };
}

export async function getDailyPageData(
  date?: string
): Promise<{ date: string; view: DailyReadingView; remaining: SignalView[]; routing: SignalView[] } | null> {
  const targetDate = date ?? (await getLatestDailyDate());
  if (!targetDate) return null;
  const signals = await prisma.signal.findMany({
    where: { stream: "daily", date: targetDate },
    orderBy: [{ priority: "asc" }, { sourceLine: "asc" }]
  });
  const views = signals.map(toView);
  return {
    date: targetDate,
    view: buildReadingView(signals),
    remaining: getRemainingLinks(signals),
    routing: views
  };
}
