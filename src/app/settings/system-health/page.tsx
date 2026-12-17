import Link from "next/link";
import type { Route } from "next";
import { readRecoveryOverview, SOURCES } from "@/server/services/dailyRecovery";
import { recoveryUsage } from "@/server/services/recoveryUsage";
import { RecoveryControl } from "@/components/settings/recovery-control";
import { RecoveryRefresh } from "@/components/settings/recovery-refresh";

export const dynamic = "force-dynamic";
const time = (value?: string | null) => value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";
export default async function SystemHealthPage() {
  const overview = await readRecoveryOverview();
  let usage: Awaited<ReturnType<typeof recoveryUsage>> = [];
  try { usage = await recoveryUsage(); } catch { overview.errors.push("行为记录读取失败，请检查日志；不计为零行为。"); }
  const jobs = new Map(overview.jobs.map((j) => [j.date, j]));
  const dates = [...new Set([...overview.targetDates, ...jobs.keys()])].sort();
  const target = overview.targetDates.map((date) => jobs.get(date));
  const runtime = overview.runtime, approvalDate = overview.jobs[0]?.date;
  const latest = overview.jobs.filter((j) => j.report.status === "published").sort((a, b) => b.date.localeCompare(a.date))[0];
  const actual = usage.filter((e) => e.origin === "observed");
  const days = actual.map((e) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date(e.occurred_at))).sort();
  return <section className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8">
    <RecoveryRefresh />
    <div><p className="text-sm text-muted-foreground">运行监控 · 每 15 秒刷新</p><h1 className="text-3xl font-semibold">System Health</h1><p className="mt-2 text-sm">本轮历史范围：2026-11-30 至 2026-12-13。日常任务优先；来源、日报和导入分别验收。</p></div>
    <div className="grid gap-3 sm:grid-cols-4">{[
      ["可用来源输入", `${target.filter((j) => j && SOURCES.every((s) => j.sources[s].status === "ok")).length}/14`],
      ["日报已生成", `${target.filter((j) => j?.report.status === "published").length}/14`],
      ["Web 已导入", `${target.filter((j) => j?.import.status === "ok").length}/14`],
      ["最近成功日报", latest?.date ?? "尚无已发布任务"]
    ].map(([label, value]) => <div key={label} className="rounded-lg border border-border bg-surface p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-2 text-xl font-semibold">{value}</p></div>)}</div>
    <p className="rounded border border-border p-3 text-sm">恢复调度：{overview.schedulerEnabled ? "已启用" : "尚未安装，每 15 分钟唤醒需单独审批；当前可手动运行 worker"}。待处理操作 {overview.pendingControls} 项。</p>
    {overview.errors.map((e) => <p key={e} role="alert" className="text-sm text-red-600">{e}</p>)}
    <section className="rounded-lg border border-border p-4"><h2 className="text-xl font-semibold">模型确认</h2><p className="mt-2 text-sm">状态：{runtime?.status ?? "未初始化"} · Mac 通知：{runtime?.notificationOK ? "已送达" : "未确认送达，待办仍保留在此"}</p><p className="text-sm">{runtime?.message}</p>
      {([['当前配置', runtime?.active], ['待确认配置', runtime?.candidate]] as const).map(([name, c]) => <div className="mt-2 text-sm" key={name}>{name}：{c ? <><span>{c.model ?? "CLI 默认（待验证）"} / {c.provider} / CLI {c.cli_version}</span><p className="break-all text-xs text-muted-foreground">版本 {c.fingerprint}</p></> : "无"}</div>)}
      {approvalDate && runtime?.candidate && ["waiting_model_confirmation", "paused"].includes(runtime.status) && <div className="mt-3 flex flex-wrap gap-2">{([['candidate', '验证新配置'], ...(runtime.active ? [['previous', '保留上一配置']] : []), ['pause', '继续暂停']] as string[][]).map(([choice, label]) => <RecoveryControl key={choice} label={label} input={{ date: approvalDate, action: "model_approve", target: "runtime", fingerprint: runtime.candidate!.fingerprint, choice }} />)}</div>}
      <p className="mt-3 text-xs text-muted-foreground">确认绑定显示的配置版本。最小只读验证成功后才能恢复生成；失败继续暂停。更换模型可通过 CLI model-propose 提交明确名称。</p>
    </section>
    <section><h2 className="mb-3 text-xl font-semibold">逐日回补与回顾清单</h2><div className="grid gap-3 md:grid-cols-2">{dates.map((date) => { const job = jobs.get(date); return <article key={date} className="rounded-lg border border-border p-4"><h3 className="font-semibold">{date} {job?.paused && '· 已暂停'}</h3>{job ? <>
      <ul className="my-2 space-y-1 text-sm">{SOURCES.map((s) => <li key={s}>{s}：{job.sources[s].status} · {job.sources[s].item_count} 条{job.sources[s].reused && ' · 已复用'}{job.sources[s].fetch_mode === 'historical_snapshot_reconstruction' && ' · 快照重建'}{job.sources[s].error && <p className="text-red-600">{job.sources[s].error}</p>}{job.sources[s].next_retry_at && <p>下次重试 {time(job.sources[s].next_retry_at)}</p>}</li>)}</ul>
      <p className="text-sm">日报：{job.report.status} · 版本 {job.report.revision ?? 0} · {time(job.report.generated_at)}</p><p className="text-sm">导入：{job.import.status}</p>{[job.report.error, job.import.error].filter(Boolean).map((e) => <p key={e} className="text-xs text-red-600">{e}</p>)}
      <div className="mt-3 flex flex-wrap gap-2"><RecoveryControl label="重试未完成步骤" input={{ date, action: "retry", target: "job" }} /><RecoveryControl label={job.paused ? "恢复" : "暂停"} input={{ date, action: job.paused ? "resume" : "pause", target: "job" }} />{job.import.status === "ok" && <Link className="text-sm text-primary underline" href={`/library/reports/${date}` as Route}>阅读与回顾 →</Link>}</div>
      <p className="mt-2 text-xs text-muted-foreground">已查看 {usage.filter((e) => e.report_date === date && e.action === 'view').length} · 已读 {usage.filter((e) => e.report_date === date && e.action === 'read').length} · 确认 {usage.filter((e) => e.report_date === date && e.action === 'confirm').length} · 完成任务 {usage.filter((e) => e.report_date === date && e.action === 'task_completed').length}</p>
    </> : <p className="mt-2 text-sm text-muted-foreground">未提交任务；不会自动扩大历史范围。</p>}</article>; })}</div></section>
    <section className="rounded-lg border border-border p-4"><h2 className="text-xl font-semibold">真实使用记录</h2><p className="mt-2 text-sm">内容覆盖：14 天；实际行为周期：{days.length ? `${days[0]} 至 ${days.at(-1)}` : "暂无"}；有证据的历史补录：{usage.filter((e) => e.origin === "historical_backfill").length} 条。</p><p className="text-xs text-muted-foreground">现在回顾历史内容，行为按当前真实时间记录。分类确认和任务完成来自现有审计记录。</p></section>
    {overview.controlResults.length > 0 && <section><h2 className="text-xl font-semibold">最近操作结果</h2>{overview.controlResults.map((r) => <p key={r.id} className="text-sm">{r.id.slice(0, 8)} · {r.status} {r.error}</p>)}</section>}
  </section>;
}
