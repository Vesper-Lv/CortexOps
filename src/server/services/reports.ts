import { prisma } from "@/server/db";
import type { FivePartSection } from "@/server/importers/dailyReportParser";
import { parseSignalRaw, pickSummary } from "@/server/signalRaw";

export type DailyReportSignalItem = {
  id: string;
  title: string | null;
  originalUrl: string | null;
  sourceUrl: string | null;
  finalPool: string | null;
  suggestedPool: string | null;
  humanStatus: string | null;
  displaySummary: string;
  reason: string | null;
  metadataPending: boolean;
  sourceStatus: string;
  sourceReason: string | undefined;
  sourceCheckedAt: string | undefined;
  historicalLimitation: string | undefined;
};

export type DailyReportListItem = {
  date: string;
  sourceFile: string;
  sectionCount: number;
};

export type ArchiveReportListItem = {
  id: string;
  reportType: string;
  title: string;
  periodStart: string | null;
  periodEnd: string | null;
  sourceFile: string;
};

export type ReportDetail =
  | {
      kind: "daily";
      date: string;
      sourceFile: string;
      fivePart: FivePartSection[];
    }
  | {
      kind: "archive";
      id: string;
      reportType: string;
      title: string;
      periodStart: string | null;
      periodEnd: string | null;
      rawMarkdown: string;
      sourceFile: string;
    };

export async function listDailyReports(): Promise<DailyReportListItem[]> {
  const rows = await prisma.dailyReport.findMany({ orderBy: { date: "desc" } });
  return rows.map((r) => {
    const fivePart = JSON.parse(r.fivePartJson) as FivePartSection[];
    return {
      date: r.date,
      sourceFile: r.sourceFile,
      sectionCount: Array.isArray(fivePart)
        ? fivePart.filter((s) => typeof s?.content === "string" && s.content.trim().length > 0).length
        : 0,
    };
  });
}

export async function listArchiveReports(reportType?: string): Promise<ArchiveReportListItem[]> {
  const rows = await prisma.archiveReport.findMany({
    where: reportType ? { reportType } : undefined,
    orderBy: { periodStart: "desc" }
  });
  return rows.map((r) => ({
    id: r.id,
    reportType: r.reportType,
    title: r.title,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    sourceFile: r.sourceFile
  }));
}

export async function listDailyReportSignals(date: string): Promise<DailyReportSignalItem[]> {
  const rows = await prisma.signal.findMany({
    where: { stream: "daily", date },
    orderBy: { sourceLine: "asc" },
    select: {
      id: true,
      title: true,
      originalUrl: true,
      sourceUrl: true,
      aihotSummary: true,
      reason: true,
      rawJson: true,
      finalPool: true,
      suggestedPool: true,
      humanStatus: true
    }
  });
  return rows.map(({ rawJson, aihotSummary, reason, ...signal }) => {
    let rawJsonValid = true;
    try {
      JSON.parse(rawJson);
    } catch {
      rawJsonValid = false;
    }
    const raw = parseSignalRaw(rawJson);
    const metadataPending = !rawJsonValid || raw.metadataStatus === "pending" || raw.summaryStatus === "pending_metadata";
    return {
      ...signal,
      displaySummary: metadataPending ? "" : pickSummary(raw, aihotSummary, null),
      reason,
      metadataPending,
      sourceStatus: raw.sourceStatus ?? "unverified",
      sourceReason: raw.sourceReason,
      sourceCheckedAt: raw.sourceCheckedAt,
      historicalLimitation: raw.historicalLimitation
    };
  });
}

export async function getDailyReportDetail(date: string): Promise<ReportDetail | null> {
  const row = await prisma.dailyReport.findUnique({ where: { date } });
  if (!row) return null;
  return {
    kind: "daily",
    date: row.date,
    sourceFile: row.sourceFile,
    fivePart: JSON.parse(row.fivePartJson) as FivePartSection[],
  };
}

export async function getArchiveReportDetail(id: string): Promise<ReportDetail | null> {
  const row = await prisma.archiveReport.findUnique({ where: { id } });
  if (!row) return null;
  return {
    kind: "archive",
    id: row.id,
    reportType: row.reportType,
    title: row.title,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    rawMarkdown: row.rawMarkdown,
    sourceFile: row.sourceFile
  };
}

export async function getPaperRadarForPeriod(periodEnd: string | null): Promise<ReportDetail | null> {
  if (!periodEnd) return getLatestArchiveReport("paper_radar");
  const row = await prisma.archiveReport.findFirst({
    where: {
      reportType: "paper_radar",
      OR: [{ periodStart: periodEnd }, { sourceFile: { contains: `${periodEnd}-paper-radar.md` } }]
    },
    orderBy: { periodStart: "desc" }
  });
  if (!row) return null;
  return {
    kind: "archive",
    id: row.id,
    reportType: row.reportType,
    title: row.title,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    rawMarkdown: row.rawMarkdown,
    sourceFile: row.sourceFile
  };
}

export async function getLatestArchiveReport(reportType: string): Promise<ReportDetail | null> {
  const row = await prisma.archiveReport.findFirst({
    where: { reportType },
    orderBy: { periodStart: "desc" }
  });
  if (!row) return null;
  return {
    kind: "archive",
    id: row.id,
    reportType: row.reportType,
    title: row.title,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    rawMarkdown: row.rawMarkdown,
    sourceFile: row.sourceFile
  };
}
