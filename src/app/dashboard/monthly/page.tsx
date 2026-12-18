import { CalendarDays } from "lucide-react";
import { PeriodListPicker, type PeriodOption } from "@/components/dashboard/date-picker-nav";
import { MonthlyReportView } from "@/components/dashboard/monthly-report-view";
import { PeriodTrackingPanel } from "@/components/dashboard/period-tracking-panel";
import { WorkbenchPage } from "@/components/layout/workbench-page";
import { parseMonthlyReportMarkdown } from "@/server/importers/monthlyReportParser";
import { getLatestDailyDate } from "@/server/services/dailyView";
import {
  getPeriodTracking,
  monthWindowContaining
} from "@/server/services/periodTracking";
import {
  getArchiveReportDetail,
  getLatestArchiveReport,
  listArchiveReports
} from "@/server/services/reports";
import { displayMonthlyTitle, formatPeriodRange } from "@/shared/reportDisplay";

export const dynamic = "force-dynamic";

export default async function MonthlyPage({
  searchParams
}: {
  searchParams: Promise<{ id?: string }>;
}) {
  const { id: requestedId } = await searchParams;
  const [selectedOrLatest, allMonthly, latestDaily] = await Promise.all([
    requestedId ? getArchiveReportDetail(requestedId) : getLatestArchiveReport("monthly"),
    listArchiveReports("monthly"),
    getLatestDailyDate()
  ]);
  const report =
    selectedOrLatest && selectedOrLatest.kind === "archive" && selectedOrLatest.reportType === "monthly"
      ? selectedOrLatest
      : await getLatestArchiveReport("monthly");

  const window =
    report?.kind === "archive" && report.periodStart && report.periodEnd
      ? { start: report.periodStart, end: report.periodEnd }
      : monthWindowContaining(latestDaily ?? new Date().toISOString().slice(0, 10));
  const tracking = await getPeriodTracking(window.start, window.end);

  if (!report || report.kind !== "archive") {
    return (
      <section className="mx-auto flex max-w-4xl flex-col gap-6">
        <PeriodTrackingPanel title="本月追踪" metrics={tracking.metrics} tables={tracking.tables} />
        <WorkbenchPage
          eyebrow="Monthly review"
          title="Monthly"
          description="Read the monthly direction review and calibration signals."
          metrics={[
            { label: "Monthly reports", value: "0", detail: "Import state/monthly/*.md" },
            { label: "Signals", value: String(tracking.metrics.signalCount), detail: "In tracking window" },
            { label: "Focus alignment", value: "-", detail: "See Focus Rules" }
          ]}
          emptyState={{
            icon: CalendarDays,
            title: "No monthly report yet",
            description:
              "Place monthly automation markdown under state/monthly/ and run npm run import.",
            actions: [{ icon: CalendarDays, label: "Monthly schedule", tone: "primary" }]
          }}
        />
      </section>
    );
  }

  const sections = parseMonthlyReportMarkdown(report.rawMarkdown);
  const title = displayMonthlyTitle(report.periodStart);
  const range = formatPeriodRange(report.periodStart, report.periodEnd);

  const options: PeriodOption[] = allMonthly.map((m) => ({
    id: m.id,
    label: displayMonthlyTitle(m.periodStart),
    sublabel: m.periodStart?.slice(0, 7) ?? undefined,
    href: `/dashboard/monthly?id=${m.id}`
  }));
  const curIdx = allMonthly.findIndex((m) => m.id === report.id);
  const prevItem = curIdx >= 0 && curIdx < allMonthly.length - 1 ? allMonthly[curIdx + 1] : null;
  const nextItem = curIdx > 0 ? allMonthly[curIdx - 1] : null;

  return (
    <section className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">Monthly review</p>
          <h2 className="mt-2 text-3xl font-semibold text-foreground">{title}</h2>
          {range && <p className="mt-1 text-sm text-muted-foreground">{range}</p>}
        </div>
        <PeriodListPicker
          currentId={report.id}
          currentLabel={report.periodStart?.slice(0, 7) ?? title}
          prevHref={prevItem ? `/dashboard/monthly?id=${prevItem.id}` : null}
          nextHref={nextItem ? `/dashboard/monthly?id=${nextItem.id}` : null}
          prevLabel="上个月"
          nextLabel="下个月"
          options={options}
        />
      </div>
      <PeriodTrackingPanel title="本月追踪" metrics={tracking.metrics} tables={tracking.tables} />
      <MonthlyReportView sections={sections} />
    </section>
  );
}
