import { RecoveryControl } from "@/components/settings/recovery-control";
import { getLongTermSystemHealth } from "@/server/services/systemHealth";

export const dynamic = "force-dynamic";

const STATUS_DOT: Record<string, { label: string; cls: string }> = {
  ok: { label: "正常", cls: "bg-emerald-500/10 text-emerald-700" },
  idle: { label: "待机", cls: "bg-muted text-muted-foreground" },
  frozen: { label: "已冻结", cls: "bg-slate-500/10 text-slate-600" },
  warn: { label: "需关注", cls: "bg-amber-500/10 text-amber-700" }
};

export default async function SystemHealthPage() {
  const health = await getLongTermSystemHealth();
  const { engine, automations, sources, dbStats, topPositiveWeights, topNegativeWeights } = health;
  const needsApproval =
    engine.candidateFingerprint &&
    engine.approvalDate &&
    ["waiting_model_confirmation", "paused"].includes(engine.status);

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">
          Operations Monitor
        </p>
        <h2 className="mt-2 text-3xl font-semibold text-foreground">System Health</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          长期运行健康总览：AI 生成引擎、4 条自动化管线、外部信源状态与偏好权重学习透视。
        </p>
      </div>

      {/* 1. AI Engine & Drift Gate */}
      <div className="rounded-xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-foreground">1. AI 引擎与漂移门禁</h3>
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
              engine.status === "ready"
                ? "bg-emerald-500/10 text-emerald-700"
                : "bg-amber-500/10 text-amber-700"
            }`}
          >
            {engine.status === "ready" ? "运行就绪" : engine.status}
          </span>
        </div>

        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
          <div className="rounded-lg bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">当前锁定模型</dt>
            <dd className="mt-1 font-semibold text-foreground">{engine.model ?? "—"}</dd>
          </div>
          <div className="rounded-lg bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">CLI 运行时</dt>
            <dd className="mt-1 font-semibold text-foreground">
              {engine.provider ?? "antigravity"}
              {engine.cliVersion ? ` · v${engine.cliVersion}` : ""}
            </dd>
          </div>
          <div className="rounded-lg bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">最近 CLI 自动探针放行</dt>
            <dd className="mt-1 text-xs font-medium text-foreground">
              {engine.lastAutoApproval ?? "尚未发生版本升级"}
            </dd>
          </div>
        </dl>

        {needsApproval && (
          <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <p className="font-semibold">
              检测到模型或 CLI 实质变更待确认：{engine.candidateModel} / CLI {engine.candidateVersion}
            </p>
            {engine.message && <p className="mt-1">{engine.message}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <RecoveryControl
                label="探针验证并启用"
                input={{
                  date: engine.approvalDate!,
                  action: "model_approve",
                  target: "runtime",
                  fingerprint: engine.candidateFingerprint!,
                  choice: "candidate"
                }}
              />
              <RecoveryControl
                label="继续暂停"
                input={{
                  date: engine.approvalDate!,
                  action: "model_approve",
                  target: "runtime",
                  fingerprint: engine.candidateFingerprint!,
                  choice: "pause"
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* 2. 4 Automation Pipelines */}
      <div className="rounded-xl border border-border bg-surface p-5">
        <h3 className="text-base font-semibold text-foreground">2. 自动化管线最新状态</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {automations.map((a) => (
            <div key={a.key} className="flex items-center justify-between rounded-lg border border-border bg-background p-3">
              <div>
                <p className="text-sm font-medium text-foreground">{a.label}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{a.cadence}</p>
              </div>
              <div className="text-right">
                <p className="text-xs font-semibold text-foreground">{a.latestDate ?? "暂无记录"}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">累计 {a.totalCount} 份</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 3. External Data Sources */}
      <div className="rounded-xl border border-border bg-surface p-5">
        <h3 className="text-base font-semibold text-foreground">3. 信源健康度（必达源与可选降级源）</h3>
        <ul className="mt-3 divide-y divide-border">
          {sources.map((src) => {
            const badge = STATUS_DOT[src.status] ?? STATUS_DOT.idle;
            return (
              <li key={src.name} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <div className="flex items-center gap-2">
                  <span className={`rounded px-2 py-0.5 text-xs font-medium ${badge.cls}`}>
                    {badge.label}
                  </span>
                  <span className="font-medium text-foreground">{src.name}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {src.tier}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">{src.detail}</span>
              </li>
            );
          })}
        </ul>
      </div>

      {/* 4. Preference Weights & Local SQLite Overview */}
      <div className="rounded-xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-foreground">4. 偏好权重引擎与本地库概览</h3>
          <span className="text-xs text-muted-foreground">
            信号 {dbStats.signals} · 日报 {dbStats.dailyReports} · 候选池 {dbStats.candidates} · Memo {dbStats.memos} · 反馈事件 {dbStats.behaviorEvents}
          </span>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg border border-border bg-background p-3">
            <p className="text-xs font-semibold text-emerald-700">正向高权重（系统优先推荐）</p>
            {topPositiveWeights.length === 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">尚无正反馈记录，在 Today 入池或点赞后自动累积。</p>
            ) : (
              <ul className="mt-2 space-y-1.5 text-xs">
                {topPositiveWeights.map((w) => (
                  <li key={`${w.dimension}:${w.key}`} className="flex items-center justify-between">
                    <span className="text-foreground">
                      <span className="mr-1.5 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        {w.dimension === "tag" ? "标签" : "来源"}
                      </span>
                      {w.key}
                    </span>
                    <span className="font-mono font-semibold text-emerald-700">
                      +{w.weight.toFixed(1)} ({w.eventCount}次)
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-lg border border-border bg-background p-3">
            <p className="text-xs font-semibold text-red-700">负向降权（系统自动去噪）</p>
            {topNegativeWeights.length === 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">尚无负反馈记录，在 Today 点击「踩·跳过」后自动累积。</p>
            ) : (
              <ul className="mt-2 space-y-1.5 text-xs">
                {topNegativeWeights.map((w) => (
                  <li key={`${w.dimension}:${w.key}`} className="flex items-center justify-between">
                    <span className="text-foreground">
                      <span className="mr-1.5 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        {w.dimension === "tag" ? "标签" : "来源"}
                      </span>
                      {w.key}
                    </span>
                    <span className="font-mono font-semibold text-red-700">
                      {w.weight.toFixed(1)} ({w.eventCount}次)
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
