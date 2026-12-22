import Link from "next/link";
import type { Route } from "next";
import { FivePartSummary } from "@/components/dashboard/five-part-summary";
import { ReadingPack } from "@/components/dashboard/reading-pack";
import { getDailyPageData } from "@/server/services/dailyView";
import { getDailyReportDetail, listDailyReportSignals } from "@/server/services/reports";
import { listReportTasks } from "@/server/services/tasks";
import { readUsageEvents, validDate } from "@/server/services/dailyRecovery";
import { RetrospectivePanel } from "@/components/library/retrospective-panel";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ date: string }> };

export default async function DailyReportDetailPage({ params }: PageProps) {
  const { date } = await params;
  validDate(date);
  const [report, pageData] = await Promise.all([
    getDailyReportDetail(date),
    getDailyPageData(date)
  ]);

  const hasReport = report?.kind === "daily";
  const signals = hasReport ? await listDailyReportSignals(date) : [];
  const tasks = hasReport ? await listReportTasks(date) : [];
  const read = hasReport && (await readUsageEvents(process.cwd())).some((e) => e.report_date === date && e.action === "read");
  const readingPack = pageData?.view.readingPack ?? [];
  const fivePart = hasReport ? report.fivePart : [];
  const hasAnything =
    hasReport ||
    readingPack.length > 0 ||
    fivePart.some((s) => s.content.trim().length > 0);

  if (!hasAnything) {
    return (
      <section className="mx-auto max-w-4xl px-4 py-8">
        <p className="text-sm text-muted-foreground">
          未找到 {date} 的日报或阅读包数据。
        </p>
        <Link href="/library/reports" className="mt-2 inline-block text-sm text-primary hover:underline">
          ← 返回 Reports
        </Link>
      </section>
    );
  }

  return (
    <section className="mx-auto flex max-w-4xl flex-col gap-6 px-4 py-8">
      <div>
        <Link href="/library/reports" className="text-sm text-primary hover:underline">
          ← Reports
        </Link>
        <h2 className="mt-2 text-3xl font-semibold">Daily · {date}</h2>
        {hasReport ? (
          <p className="mt-1 text-xs text-muted-foreground">{report.sourceFile}</p>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">仅有分拣 / 阅读包数据（无日报文件）</p>
        )}
      </div>

      <div>
        <h3 className="mb-3 text-xl font-semibold text-foreground">五段式日报</h3>
        <FivePartSummary sections={fivePart} />
      </div>

      {hasReport && <RetrospectivePanel date={date} signals={signals} tasks={tasks} read={read} />}


      <div>
        <h3 className="mb-3 text-xl font-semibold text-foreground">阅读包（只读）</h3>
        {readingPack.length > 0 ? (
          <ReadingPack items={readingPack} />
        ) : (
          <p className="rounded-md border border-dashed border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
            该日阅读包为空。
          </p>
        )}
      </div>

      <Link
        href={`/dashboard/today?date=${date}` as Route}
        className="text-sm font-medium text-primary hover:underline"
      >
        在 Dashboard/Today 操作 →
      </Link>
    </section>
  );
}
