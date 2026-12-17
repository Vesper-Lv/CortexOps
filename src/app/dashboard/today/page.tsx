import Link from "next/link";
import { BookOpen, CheckCircle2, ListChecks } from "lucide-react";
import { WorkbenchPage } from "@/components/layout/workbench-page";
import { ActiveTasksStrip } from "@/components/dashboard/active-tasks-strip";
import { FivePartSummary } from "@/components/dashboard/five-part-summary";
import { PracticePicker } from "@/components/dashboard/practice-picker";
import { DailyReadingWorkflow } from "@/components/dashboard/daily-reading-workflow";
import { getDailyPageData } from "@/server/services/dailyView";
import { getDailyReport, getDailySession } from "@/server/services/dailyReport";
import { findPracticeTaskId, listActiveTasks } from "@/server/services/tasks";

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
        description="Read the latest radar, review the 30-minute pack, choose one practice, and confirm routing suggestions."
        metrics={[
          { label: "Reading pack", value: "-", detail: "Run npm run import to load daily state" },
          { label: "Remaining links", value: "-", detail: "No active daily state" },
          { label: "Practice choice", value: "-", detail: "Not selected" }
        ]}
        emptyState={{
          icon: BookOpen,
          title: "No imported daily report yet",
          description:
            "Import state/daily/*-links.jsonl (npm run import), then this page renders the reading pack and remaining links.",
          actions: [
            { icon: ListChecks, label: "Import pipeline", tone: "primary" },
            { icon: CheckCircle2, label: "Codex automation remains source" }
          ]
        }}
      />
    );
  }

  const { date, view, remaining } = data;
  const [report, session, activeTasks] = await Promise.all([
    getDailyReport(date),
    getDailySession(date),
    listActiveTasks()
  ]);
  const practiceTaskId =
    session?.selectedPracticeIndex != null
      ? await findPracticeTaskId(date, session.selectedPracticeIndex)
      : null;

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-[0.16em] text-primary">Daily command center</p>
        <h2 className="mt-3 text-4xl font-semibold text-foreground">Today · {date}</h2>
      </div>

      <ActiveTasksStrip tasks={activeTasks} />

      <div className="rounded-md border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        已收集 {view.collectedCount} 条 · 原文内容已核验 {view.sourceVerifiedCount} 条 · 元数据待补全 {view.pendingMetadataCount} 条
        <br />
        AI 原始建议入选 {view.aiSelectedCount} 条 · 当前阅读包 {view.selectedCount} 条 · 未入选 {view.remainingCount} 条 ·{" "}
        <Link href={`/inbox/today?date=${date}`} className="font-medium text-primary hover:underline">
          去 Inbox 分拣
        </Link>
      </div>

      {report && (
        <div>
          <h3 className="mb-3 text-xl font-semibold text-foreground">五段式日报</h3>
          <FivePartSummary sections={report.fivePart} />
        </div>
      )}

      {report && (
        <div>
          <h3 className="mb-3 text-xl font-semibold text-foreground">今日练习三选一</h3>
          {report.practices.length > 0 ? (
            <PracticePicker
              date={date}
              practices={report.practices}
              session={session}
              practiceTaskId={practiceTaskId}
            />
          ) : (
            <p className="rounded-md border border-dashed border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
              今日练习暂无结构化内容（§4 需符合 `1. **标题**｜正文`）。重新导入日报后可恢复。
            </p>
          )}
        </div>
      )}

      <DailyReadingWorkflow key={date} date={date} items={view.readingPack} remaining={remaining} />
    </section>
  );
}
