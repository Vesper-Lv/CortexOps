import Link from "next/link";
import type { getLegacyDailyPractice } from "@/server/services/dailyPractice";

export function LegacyPractice({ practice }: { practice: NonNullable<Awaited<ReturnType<typeof getLegacyDailyPractice>>> }) {
  return (
    <div className="rounded-md border border-border bg-surface p-4">
      <p className="text-sm text-muted-foreground">历史练习已确认</p>
      <h4 className="mt-1 font-semibold">{practice.title}</h4>
      {practice.suggestion && <p className="my-2 whitespace-pre-wrap text-sm">{practice.suggestion}</p>}
      {practice.taskId
        ? <Link href={`/dashboard/tasks#task-${practice.taskId}`} className="text-sm font-medium text-primary underline">打开任务 · {practice.taskTitle}</Link>
        : <p className="text-sm text-muted-foreground">未找到关联任务。</p>}
    </div>
  );
}
