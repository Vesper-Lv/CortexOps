import Link from "next/link";
import { ArrowLeft, ArrowRight, BookOpen, CheckCircle2, Cpu, ListChecks } from "lucide-react";
import { WorkbenchPage } from "@/components/layout/workbench-page";
import { ActiveTasksStrip } from "@/components/dashboard/active-tasks-strip";
import { FivePartSummary } from "@/components/dashboard/five-part-summary";
import { LegacyPractice } from "@/components/dashboard/legacy-practice";
import { PracticePicker } from "@/components/dashboard/practice-picker";
import { TodayTriageWorkspace } from "@/components/dashboard/today-triage-workspace";
import { isPlanBSections } from "@/server/importers/dailyReportParser";
import { getDailyPractice } from "@/server/services/dailyPractice";
import { getAdjacentDailyDates, getDailyPageData } from "@/server/services/dailyView";
import { getDailyReport } from "@/server/services/dailyReport";
import { loadModelsMonitorData } from "@/server/services/modelsMonitor";
import { listActiveTasks } from "@/server/services/tasks";

export const dynamic = "force-dynamic";

type PageProps = {
  searchParams: Promise<{ date?: string }>;
};

export default async function TodayPage({ searchParams }: PageProps) {
  const { date: dateParam } = await searchParams;
  const data = await getDailyPageData(dateParam);

  if (!data) {
    return (
      <WorkbenchPage
        eyebrow="Daily command center"
        title="Today"
        description="Read the 30-second briefing, triage the <=10 Shortlist with one-click pills, and confirm routing suggestions."
        metrics={[
          { label: "Shortlist", value: "-", detail: "Run npm run import to load daily state" },
          { label: "Muted layer", value: "-", detail: "No active daily state" },
          { label: "Engine", value: "agy", detail: "Antigravity CLI · Gemini 4 Neon" }
        ]}
        emptyState={{
          icon: BookOpen,
          title: "No imported daily report yet",
          description:
            "Import state/daily/active/*-links.jsonl (npm run import), then this page renders the 30-second briefing and Shortlist.",
          actions: [
            { icon: ListChecks, label: "Import pipeline", tone: "primary" },
            { icon: CheckCircle2, label: "Antigravity CLI remains source" }
          ]
        }}
      />
    );
  }

  const { date, view, remaining } = data;
  const [report, practice, adjacent, activeTasks, modelsData] = await Promise.all([
    getDailyReport(date),
    getDailyPractice(date),
    typeof getAdjacentDailyDates === "function"
      ? getAdjacentDailyDates(date)
      : Promise.resolve({ prevDate: null, nextDate: null, availableDates: [] }),
    listActiveTasks(),
    loadModelsMonitorData()
  ]);

  const isPlanB = report ? isPlanBSections(report.fivePart) : false;

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {/* Header + Date Switcher + Light Model Diff Pill */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">
            Daily command center
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h2 className="text-3xl font-semibold text-foreground">Today</h2>
            <div className="inline-flex items-center rounded-lg border border-border bg-surface text-sm">
              {adjacent.prevDate ? (
                <Link
                  href={`/dashboard/today?date=${adjacent.prevDate}`}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground transition hover:text-foreground"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>前一天</span>
                </Link>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground/40">
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>前一天</span>
                </span>
              )}
              <span className="border-x border-border px-3 py-1 font-medium text-foreground">
                {date}
              </span>
              {adjacent.nextDate ? (
                <Link
                  href={`/dashboard/today?date=${adjacent.nextDate}`}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground transition hover:text-foreground"
                >
                  <span>后一天</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 text-muted-foreground/40">
                  <span>后一天</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </span>
              )}
            </div>
          </div>
        </div>

        {modelsData.recentDiffCount > 0 && (
          <Link
            href={"/tools/models" as never}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
          >
            <Cpu className="h-3.5 w-3.5 text-primary" />
            <span>近期模型异动 {modelsData.recentDiffCount} 条 → 查看</span>
          </Link>
        )}
      </div>

      <ActiveTasksStrip tasks={activeTasks} />

      {report && (
        <div>
          <h3 className="mb-3 text-lg font-semibold text-foreground">
            {isPlanB ? "30 秒早报" : "五段式日报"}
          </h3>
          <FivePartSummary sections={report.fivePart} />
        </div>
      )}

      <TodayTriageWorkspace
        key={date}
        date={date}
        shortlist={view.readingPack}
        muted={remaining}
      />

      <details className="rounded-lg border border-border bg-surface p-4">
        <summary className="cursor-pointer select-none text-sm font-medium text-muted-foreground hover:text-foreground">
          工程练习
        </summary>
        <div className="mt-3">
          {practice.legacy ? (
            <LegacyPractice practice={practice.legacy} />
          ) : practice.available || practice.entry?.decision.status === "confirmed" ? (
            <PracticePicker key={date} date={date} practice={practice} />
          ) : (
            <p className="text-sm text-muted-foreground">未找到这一天的日报或分拣记录。</p>
          )}
        </div>
      </details>
    </section>
  );
}
