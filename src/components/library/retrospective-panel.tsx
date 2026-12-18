"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { recordReportUsage, confirmHistoricalSignal, createHistoricalTask, completeHistoricalTask } from "@/server/actions/retrospectiveActions";
import { POOL_OPTIONS } from "@/shared/poolOptions";
import { SignalEvidence } from "@/components/shared/signal-evidence";
import type { SignalView } from "@/server/services/dailyView";

type Signal = Pick<SignalView, "metadataPending" | "sourceStatus" | "sourceReason" | "sourceCheckedAt" | "historicalLimitation"> & { id: string; title: string | null; originalUrl: string | null; sourceUrl: string | null; displaySummary: string; reason: string | null; suggestedPool: string | null; finalPool: string | null; humanStatus: string | null };
type Task = { id: string; title: string; status: string };
export function RetrospectivePanel({ date, signals, tasks, read }: { date: string; signals: Signal[]; tasks: Task[]; read: boolean }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  useEffect(() => { recordReportUsage(date, "view").catch(() => setMessage("查看行为未能保存，可刷新重试。")); }, [date]);
  async function perform(action: () => Promise<unknown>) {
    setBusy(true);
    try { await action(); setMessage("已保存，按本次实际操作时间记录。"); router.refresh(); }
    catch (e) { setMessage(e instanceof Error ? e.message : "保存失败"); }
    finally { setBusy(false); }
  }
  return <section className="rounded-lg border border-border p-4"><h3 className="text-xl font-semibold">历史回顾</h3><p className="mt-2 text-sm text-muted-foreground">内容日期 {date}；现在的阅读、确认和任务操作使用当前实际时间。打开页面只记录查看。</p>
    <button className="my-3 rounded border border-border px-3 py-1 text-sm disabled:opacity-50" disabled={busy || read} onClick={() => perform(() => recordReportUsage(date, "read"))}>{read ? "已明确标记已读" : "我已读完这篇日报"}</button>
    <p role="status" className="text-sm text-muted-foreground">{message}</p>
    <ul className="mt-3 space-y-3">{signals.map((s) => <li key={s.id} className="rounded border border-border p-3"><p className="text-sm font-medium">{s.title}</p><SignalEvidence item={s} />{/^https?:\/\//i.test(s.originalUrl ?? s.sourceUrl ?? "") && <a className="mt-1 inline-block text-sm text-primary underline" href={s.originalUrl ?? s.sourceUrl ?? ""} target="_blank" rel="noopener noreferrer">查看原始来源 ↗</a>}<p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{s.displaySummary || "来源摘要待补全，可先查看原始链接。"}</p>
      {s.reason && <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">判断依据：{s.reason}</p>}
      <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); const pool = String(new FormData(event.currentTarget).get("pool")); void perform(() => confirmHistoricalSignal(date, s.id, pool)); }}><select name="pool" aria-label={`${s.title} 分类`} defaultValue={s.finalPool ?? s.suggestedPool ?? "archive"} className="rounded border border-border bg-surface p-1 text-sm">{POOL_OPTIONS.map((pool) => <option key={pool} value={pool}>{pool}</option>)}</select><button disabled={busy} className="rounded border border-border px-2 py-1 text-sm">{s.humanStatus === 'pending' || !s.humanStatus ? '确认分类' : '保存分类'}</button><button disabled={busy || (s.humanStatus ?? 'pending') === 'pending' || (s.finalPool ?? s.suggestedPool) === 'drop'} type="button" className="rounded border border-border px-2 py-1 text-sm disabled:opacity-50" onClick={() => perform(() => createHistoricalTask(date, s.id))}>创建关联任务</button></form></li>)}</ul>
    {tasks.length > 0 && <div className="mt-4"><h4 className="font-medium">关联任务</h4>{tasks.map((t) => <div key={t.id} className="mt-2 flex items-center justify-between gap-2 text-sm"><span>{t.title} · {t.status}</span><button disabled={busy || t.status === 'done'} className="rounded border border-border px-2 py-1 disabled:opacity-50" onClick={() => perform(() => completeHistoricalTask(date, t.id))}>{t.status === 'done' ? '已完成' : '我已完成此任务'}</button></div>)}<Link className="mt-2 inline-block text-sm text-primary underline" href="/dashboard/tasks">在任务工作台记录产物 →</Link></div>}
  </section>;
}
