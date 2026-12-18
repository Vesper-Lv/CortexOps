import Link from "next/link";
import type { Route } from "next";
import { CalendarRange } from "lucide-react";
import { PeriodListPicker, type PeriodOption } from "@/components/dashboard/date-picker-nav";
import { PeriodTrackingPanel } from "@/components/dashboard/period-tracking-panel";
import { WeeklyEligibleSignals } from "@/components/dashboard/weekly-eligible-signals";
import { WeeklyReportView } from "@/components/dashboard/weekly-report-view";
import { WorkbenchPage } from "@/components/layout/workbench-page";
import { parseWeeklyReportMarkdown } from "@/server/importers/weeklyReportParser";
import { getLatestDailyDate } from "@/server/services/dailyView";
import { getPendingSignalBacklog } from "@/server/services/inboxView";
import {
  getPeriodTracking,
  weekWindowEnding
} from "@/server/services/periodTracking";
import {
  getArchiveReportDetail,
  getLatestArchiveReport,
  listArchiveReports
} from "@/server/services/reports";
import { displayArchiveTitle, formatPeriodRange } from "@/shared/reportDisplay";
import { listSignalsForWeeklyReview } from "@/server/services/weeklyReview";

export const dynamic = "force-dynamic";

export default async function WeeklyPage({
  searchParams
}: {
  searchParams: Promise<{ id?: string }>;
}) {
  const { id: requestedId } = await searchParams;
  const [selectedOrLatest, eligibleSignals, pendingBacklog, weeklyPeers, latestDaily] = await Promise.all([
    requestedId ? getArchiveReportDetail(requestedId) : getLatestArchiveReport("weekly"),
    listSignalsForWeeklyReview(),
    getPendingSignalBacklog(),
    listArchiveReports("weekly"),
    getLatestDailyDate()
  ]);
  const report =
    selectedOrLatest && selectedOrLatest.kind === "archive" && selectedOrLatest.reportType === "weekly"
      ? selectedOrLatest
      : await getLatestArchiveReport("weekly");

  const window =
    report?.kind === "archive" && report.periodStart && report.periodEnd
      ? { start: report.periodStart, end: report.periodEnd }
      : weekWindowEnding(latestDaily ?? new Date().toISOString().slice(0, 10));
  const tracking = await getPeriodTracking(window.start, window.end);

  const pendingBanner =
    pendingBacklog.length > 0 ? (
      <div className="rounded-md border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        仍有 {pendingBacklog.length} 条历史待分拣信号 →{" "}
        <Link href={"/dashboard/today" as Route} className="font-medium text-primary hover:underline">
          去 Today 处理
        </Link>
      </div>
    ) : null;

  if (!report || report.kind !== "archive") {
    return (
      <section className="mx-auto flex max-w-4xl flex-col gap-6">
        {pendingBanner}
        <PeriodTrackingPanel title="本周追踪" metrics={tracking.metrics} tables={tracking.tables} />
        <WeeklyEligibleSignals signals={eligibleSignals} />
        <WorkbenchPage
          eyebrow="Weekly digest"
          title="Weekly"
          description="Read this week's execution review, missed gems, and paper radar."
          metrics={[
            { label: "Weekly reports", value: "0", detail: "Import state/weekly/*.md" },
            { label: "Eligible signals", value: String(eligibleSignals.length), detail: "Ready for automation" },
            { label: "Signals", value: String(tracking.metrics.signalCount), detail: "In tracking window" }
          ]}
          emptyState={{
            icon: CalendarRange,
            title: "No weekly report yet",
            description:
              "Place weekly automation markdown under state/weekly/ and run npm run import.",
            actions: [{ icon: CalendarRange, label: "Weekly schedule", tone: "primary" }]
          }}
        />
      </section>
    );
  }

  const sections = parseWeeklyReportMarkdown(report.rawMarkdown);
  const title = displayArchiveTitle(
    {
      id: report.id,
      reportType: report.reportType,
      periodStart: report.periodStart,
      periodEnd: report.periodEnd
    },
    weeklyPeers.map((r) => ({
      id: r.id,
      reportType: r.reportType,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd
    }))
  );
  const range = formatPeriodRange(report.periodStart, report.periodEnd);

  const options: PeriodOption[] = weeklyPeers.map((w) => ({
    id: w.id,
    label: w.periodEnd ?? w.periodStart ?? w.title,
    sublabel: formatPeriodRange(w.periodStart, w.periodEnd) || undefined,
    href: `/dashboard/weekly?id=${w.id}`
  }));
  const curIdx = weeklyPeers.findIndex((w) => w.id === report.id);
  const prevItem = curIdx >= 0 && curIdx < weeklyPeers.length - 1 ? weeklyPeers[curIdx + 1] : null;
  const nextItem = curIdx > 0 ? weeklyPeers[curIdx - 1] : null;

  return (
    <section className="mx-auto flex max-w-4xl flex-col gap-6">
      {pendingBanner}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">Weekly digest</p>
          <h2 className="mt-2 text-3xl font-semibold text-foreground">{title}</h2>
          {range && <p className="mt-1 text-sm text-muted-foreground">{range}</p>}
        </div>
        <PeriodListPicker
          currentId={report.id}
          currentLabel={report.periodEnd ?? report.periodStart ?? title}
          prevHref={prevItem ? `/dashboard/weekly?id=${prevItem.id}` : null}
          nextHref={nextItem ? `/dashboard/weekly?id=${nextItem.id}` : null}
          prevLabel="上一周"
          nextLabel="下一周"
          options={options}
        />
      </div>
      <PeriodTrackingPanel title="本周追踪" metrics={tracking.metrics} tables={tracking.tables} />
      <WeeklyEligibleSignals signals={eligibleSignals} />
      <WeeklyReportView sections={sections} />
    </section>
  );
}
