import { readdir } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/server/db";
import { readState } from "@/server/services/dailyRecovery";
import { resolveCortexDataRoot } from "@/server/services/globalSearch";
import { loadModelsMonitorData } from "@/server/services/modelsMonitor";
import { loadPodcastEpisodes } from "@/server/services/podcasts";

export type EngineHealth = {
  status: string;
  model: string | null;
  provider: string | null;
  cliVersion: string | null;
  fingerprint: string | null;
  candidateModel: string | null;
  candidateVersion: string | null;
  candidateFingerprint: string | null;
  lastAutoApproval: string | null;
  message: string | null;
  approvalDate: string | null;
};

export type AutomationHealthRow = {
  key: string;
  label: string;
  cadence: string;
  latestDate: string | null;
  totalCount: number;
};

export type SourceHealthRow = {
  name: string;
  tier: "必达" | "可选";
  status: "ok" | "idle" | "warn";
  detail: string;
};

export type PreferenceWeightRow = {
  dimension: string;
  key: string;
  weight: number;
  eventCount: number;
};

export type LongTermSystemHealth = {
  engine: EngineHealth;
  automations: AutomationHealthRow[];
  sources: SourceHealthRow[];
  dbStats: {
    signals: number;
    dailyReports: number;
    candidates: number;
    tasks: number;
    memos: number;
    behaviorEvents: number;
  };
  topPositiveWeights: PreferenceWeightRow[];
  topNegativeWeights: PreferenceWeightRow[];
};

async function readLatestDailyManifest(dataRoot: string): Promise<{
  date: string | null;
  sources: Record<string, { status?: string; item_count?: number }>;
  grokXCount: number;
}> {
  const activeDir = path.join(dataRoot, "state/daily/active");
  let files: string[] = [];
  try {
    files = await readdir(activeDir);
  } catch {
    return { date: null, sources: {}, grokXCount: 0 };
  }
  const manifests = files.filter((f) => f.endsWith("-ingest-manifest.json")).sort().reverse();
  const latestFile = manifests[0];
  if (!latestFile) return { date: null, sources: {}, grokXCount: 0 };

  const date = latestFile.slice(0, 10);
  const manifest = (await readState(path.join(activeDir, latestFile))) as Record<string, unknown> | null;
  const sources = (manifest?.sources && typeof manifest.sources === "object"
    ? manifest.sources
    : {}) as Record<string, { status?: string; item_count?: number }>;

  let grokXCount = 0;
  const grokRaw = (await readState(path.join(activeDir, `${date}-grok-x-raw.json`))) as Record<string, unknown> | null;
  if (grokRaw && Array.isArray(grokRaw.items)) {
    grokXCount = grokRaw.items.length;
  }
  return { date, sources, grokXCount };
}

export async function getLongTermSystemHealth(dataRoot?: string): Promise<LongTermSystemHealth> {
  const root = dataRoot ?? (await resolveCortexDataRoot());

  const [
    runtimeRaw,
    latestDaily,
    dailyCount,
    latestWeekly,
    weeklyCount,
    latestPaper,
    paperCount,
    latestMonthly,
    monthlyCount,
    signals,
    candidates,
    tasks,
    memos,
    behaviorEvents,
    allWeights,
    podcasts,
    models,
    latestManifest
  ] = await Promise.all([
    readState(path.join(root, "state/daily/runtime.json")) as Promise<Record<string, unknown> | null>,
    prisma.dailyReport.findFirst({ orderBy: { date: "desc" }, select: { date: true } }),
    prisma.dailyReport.count(),
    prisma.archiveReport.findFirst({ where: { reportType: "weekly" }, orderBy: { periodStart: "desc" }, select: { periodStart: true } }),
    prisma.archiveReport.count({ where: { reportType: "weekly" } }),
    prisma.archiveReport.findFirst({ where: { reportType: "paper_radar" }, orderBy: { periodStart: "desc" }, select: { periodStart: true } }),
    prisma.archiveReport.count({ where: { reportType: "paper_radar" } }),
    prisma.archiveReport.findFirst({ where: { reportType: "monthly" }, orderBy: { periodStart: "desc" }, select: { periodStart: true } }),
    prisma.archiveReport.count({ where: { reportType: "monthly" } }),
    prisma.signal.count({ where: { stream: "daily" } }),
    prisma.candidate.count(),
    prisma.task.count(),
    prisma.memo.count(),
    prisma.behaviorEvent.count({ where: { undoneAt: null } }),
    prisma.preferenceWeight.findMany({ where: { eventCount: { gt: 0 } } }),
    loadPodcastEpisodes(root),
    loadModelsMonitorData(root),
    readLatestDailyManifest(root)
  ]);

  const active = (runtimeRaw?.active as Record<string, unknown> | undefined) ?? undefined;
  const candidate = (runtimeRaw?.candidate as Record<string, unknown> | undefined) ?? undefined;
  const approval = (runtimeRaw?.approval as Record<string, unknown> | undefined) ?? undefined;

  const engine: EngineHealth = {
    status: typeof runtimeRaw?.status === "string" ? runtimeRaw.status : "ready",
    model: typeof active?.model === "string" ? active.model : "gemini-4-neon-high",
    provider: typeof active?.provider === "string" ? active.provider : "antigravity",
    cliVersion: typeof active?.cli_version === "string" ? active.cli_version : null,
    fingerprint: typeof active?.fingerprint === "string" ? active.fingerprint : null,
    candidateModel: typeof candidate?.model === "string" ? candidate.model : null,
    candidateVersion: typeof candidate?.cli_version === "string" ? candidate.cli_version : null,
    candidateFingerprint: typeof candidate?.fingerprint === "string" ? candidate.fingerprint : null,
    lastAutoApproval:
      approval?.choice === "auto_approved_cli_update" && typeof approval?.at === "string"
        ? `${String(approval.previous_cli_version ?? "")} → ${String(approval.new_cli_version ?? "")} (${approval.at.slice(0, 10)})`
        : null,
    message: typeof runtimeRaw?.message === "string" ? runtimeRaw.message : null,
    approvalDate: latestDaily?.date ?? latestManifest.date ?? null
  };

  const automations: AutomationHealthRow[] = [
    { key: "daily", label: "每日 AI PM 早报", cadence: "每日 09:00", latestDate: latestDaily?.date ?? null, totalCount: dailyCount },
    { key: "weekly", label: "周度执行复盘", cadence: "每周日 20:30", latestDate: latestWeekly?.periodStart ?? null, totalCount: weeklyCount },
    { key: "paper_radar", label: "神经科学 × 心理学论文雷达", cadence: "每周日（5 篇）", latestDate: latestPaper?.periodStart ?? null, totalCount: paperCount },
    { key: "monthly", label: "月度方向复盘", cadence: "每月 1 日", latestDate: latestMonthly?.periodStart ?? null, totalCount: monthlyCount }
  ];

  const aihot = latestManifest.sources.aihot;
  const github = latestManifest.sources.github;
  const arxiv = latestManifest.sources.arxiv;

  const sources: SourceHealthRow[] = [
    {
      name: "AIhot 行业发现",
      tier: "必达",
      status: aihot?.status === "ok" ? "ok" : "warn",
      detail: aihot ? `最新 ${latestManifest.date} · ${aihot.item_count ?? 0} 条` : "暂无最新预取"
    },
    {
      name: "Grok X 双轨舆情",
      tier: "可选",
      status: latestManifest.grokXCount > 0 ? "ok" : "idle",
      detail: latestManifest.grokXCount > 0 ? `最新 ${latestManifest.date} · ${latestManifest.grokXCount} 条 (source_api_evidence)` : "按每日定时同步，缺 Key/限流自动降级"
    },
    {
      name: "GitHub 近期新项目",
      tier: "可选",
      status: github?.status === "ok" ? "ok" : "idle",
      detail: github ? `最新 ${latestManifest.date} · ${github.item_count ?? 0} 条 (created≤90d, stars>50)` : "待同步"
    },
    {
      name: "arXiv 产品/Eval 论文",
      tier: "可选",
      status: arxiv?.status === "ok" ? "ok" : "idle",
      detail: arxiv ? `最新 ${latestManifest.date} · ${arxiv.item_count ?? 0} 条` : "待同步"
    },
    {
      name: "Podwise 播客（15 档）",
      tier: "可选",
      status: podcasts.length > 0 ? "ok" : "idle",
      detail: podcasts.length > 0 ? `已入库 ${podcasts.length} 期 · 最新 ${podcasts[0]?.publishedAt || "—"}` : "尚未同步 state/podcasts/episodes.jsonl"
    },
    {
      name: "Models Monitor（11 厂商）",
      tier: "可选",
      status: models.snapshot ? "ok" : "idle",
      detail: models.snapshot
        ? `${models.snapshot.vendors.length} 厂商 ${models.snapshot.total_models} 模型 · 汇率 ${models.snapshot.fx_rate_usd_cny ?? "—"}`
        : "尚未同步 state/models/snapshot.json"
    }
  ];

  const sortedPos = allWeights
    .filter((w) => w.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6)
    .map((w) => ({ dimension: w.dimension, key: w.key, weight: w.weight, eventCount: w.eventCount }));

  const sortedNeg = allWeights
    .filter((w) => w.weight < 0)
    .sort((a, b) => a.weight - b.weight)
    .slice(0, 6)
    .map((w) => ({ dimension: w.dimension, key: w.key, weight: w.weight, eventCount: w.eventCount }));

  return {
    engine,
    automations,
    sources,
    dbStats: { signals, dailyReports: dailyCount, candidates, tasks, memos, behaviorEvents },
    topPositiveWeights: sortedPos,
    topNegativeWeights: sortedNeg
  };
}
