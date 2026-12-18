"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Cpu, ExternalLink, Star } from "lucide-react";
import type { ModelsMonitorData } from "@/server/services/modelsMonitor";

const BENCHMARK_LINKS = [
  { label: "LMSYS Chatbot Arena", href: "https://lmarena.ai/leaderboard" },
  { label: "Artificial Analysis", href: "https://artificialanalysis.ai/leaderboards/models" },
  { label: "LiveBench", href: "https://livebench.ai/" },
  { label: "OpenRouter Rankings", href: "https://openrouter.ai/rankings" },
  { label: "ModelScope 魔搭广场", href: "https://modelscope.cn/models" },
  { label: "OpenRouter 定价总览", href: "https://openrouter.ai/models" }
];

const CHANGE_BADGES: Record<string, { label: string; cls: string }> = {
  new_model: { label: "新模型", cls: "bg-blue-500/10 text-blue-700" },
  price_drop: { label: "降价", cls: "bg-emerald-500/10 text-emerald-700" },
  price_increase: { label: "涨价", cls: "bg-amber-500/10 text-amber-700" },
  context_upgrade: { label: "上下文升级", cls: "bg-purple-500/10 text-purple-700" }
};

const STORAGE_KEY = "cortexops:models:in-use";
const STORAGE_EVENT = "cortexops:models:in-use-change";

function subscribeInUse(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(STORAGE_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(STORAGE_EVENT, cb);
  };
}

function getInUseSnapshot(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "[]";
  } catch {
    return "[]";
  }
}

function getInUseServerSnapshot(): string {
  return "[]";
}

function fmtPrice(val: number | null, prefix: string): string {
  if (val === null || !Number.isFinite(val)) return "—";
  return `${prefix}${val.toFixed(2)}`;
}

function fmtCtx(ctx: number | null): string {
  if (!ctx) return "—";
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(1)}M`;
  return `${Math.round(ctx / 1000)}K`;
}

export function ModelsDashboard({ data, cutoff14d }: { data: ModelsMonitorData; cutoff14d: string }) {
  const [vendorFilter, setVendorFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [onlyInUse, setOnlyInUse] = useState(false);
  const inUseRaw = useSyncExternalStore(subscribeInUse, getInUseSnapshot, getInUseServerSnapshot);
  const inUseIds = useMemo(() => {
    try {
      return new Set(JSON.parse(inUseRaw) as string[]);
    } catch {
      return new Set<string>();
    }
  }, [inUseRaw]);

  function toggleInUse(modelId: string) {
    const next = new Set(inUseIds);
    if (next.has(modelId)) next.delete(modelId);
    else next.add(modelId);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
      window.dispatchEvent(new Event(STORAGE_EVENT));
    } catch {
      // ignore
    }
  }

  const recentDiffs = useMemo(
    () => data.changelog.filter((c) => c.date >= cutoff14d),
    [cutoff14d, data.changelog]
  );

  const filteredModels = useMemo(() => {
    const list = data.snapshot?.models ?? [];
    const q = search.trim().toLowerCase();
    return list
      .filter((m) => {
        if (vendorFilter !== "all" && m.vendor !== vendorFilter) return false;
        if (onlyInUse && !inUseIds.has(m.id)) return false;
        if (q && !`${m.id} ${m.name} ${m.vendor}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        const aUse = inUseIds.has(a.id) ? 0 : 1;
        const bUse = inUseIds.has(b.id) ? 0 : 1;
        if (aUse !== bUse) return aUse - bUse;
        return a.vendor.localeCompare(b.vendor) || a.name.localeCompare(b.name);
      });
  }, [data.snapshot?.models, inUseIds, onlyInUse, search, vendorFilter]);

  return (
    <div className="flex flex-col gap-6">
      {/* 6 authoritative benchmark & domestic model hub links */}
      <div className="rounded-xl border border-border bg-surface p-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          权威评测榜单与模型广场
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {BENCHMARK_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground transition hover:border-primary/50 hover:text-primary"
            >
              <span>{link.label}</span>
              <ExternalLink className="h-3 w-3 opacity-60" />
            </a>
          ))}
        </div>
      </div>

      {/* Recent 14-day Diff stream */}
      <div className="rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-foreground">
            近 14 天模型异动 Diff 流（{recentDiffs.length} 条）
          </h3>
          {data.snapshot && (
            <span className="text-xs text-muted-foreground">
              快照：{data.snapshot.fetched_at.slice(0, 16).replace("T", " ")} UTC
              {data.snapshot.fx_rate_usd_cny
                ? ` · 1 USD ≈ ¥${data.snapshot.fx_rate_usd_cny.toFixed(3)}`
                : ""}
            </span>
          )}
        </div>

        {recentDiffs.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            近 14 天暂无新增模型、调价或上下文升级异动。
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {recentDiffs.slice(0, 30).map((item, idx) => {
              const badge = CHANGE_BADGES[item.change_type] ?? {
                label: item.change_type,
                cls: "bg-muted text-muted-foreground"
              };
              return (
                <li key={`${item.model_id}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded px-2 py-0.5 text-xs font-medium ${badge.cls}`}>
                      {badge.label}
                    </span>
                    <span className="font-medium text-foreground">{item.model_name}</span>
                    <span className="text-xs text-muted-foreground">({item.vendor})</span>
                    {item.summary && <span className="text-xs text-muted-foreground">— {item.summary}</span>}
                  </div>
                  <span className="text-xs text-muted-foreground">{item.date}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 11-vendor USD + CNY comparison table */}
      {!data.snapshot ? (
        <div className="rounded-xl border border-dashed border-border bg-muted/30 px-6 py-10 text-center">
          <Cpu className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-2 text-sm text-muted-foreground">
            尚未生成模型快照，请运行 <code>python3 scripts/models-sync.py --data-root /Users/jiexinlv/CortexOps</code>。
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-foreground">
              {data.snapshot.vendors.length} 厂商模型对比表（共 {filteredModels.length} / {data.snapshot.total_models} 个）
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选模型名或 ID…"
                className="rounded-md border border-border bg-background px-3 py-1.5 text-xs"
              />
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={onlyInUse}
                  onChange={(e) => setOnlyInUse(e.target.checked)}
                />
                <span>只看「我当前在用」({inUseIds.size})</span>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setVendorFilter("all")}
              className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                vendorFilter === "all"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              全部厂商
            </button>
            {data.snapshot.vendors.map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setVendorFilter(v)}
                className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                  vendorFilter === v
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:text-foreground"
                }`}
              >
                {v}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="py-2 pr-2">在用</th>
                  <th className="py-2 pr-3">厂商</th>
                  <th className="py-2 pr-3">模型</th>
                  <th className="py-2 pr-3">上下文</th>
                  <th className="py-2 pr-3">输入 / 1M (USD)</th>
                  <th className="py-2 pr-3">输出 / 1M (USD)</th>
                  <th className="py-2 pr-3">输入 / 1M (RMB)</th>
                  <th className="py-2">输出 / 1M (RMB)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredModels.slice(0, 120).map((m) => {
                  const active = inUseIds.has(m.id);
                  return (
                    <tr key={m.id} className={active ? "bg-primary/5" : "hover:bg-muted/30"}>
                      <td className="py-2 pr-2">
                        <button
                          type="button"
                          aria-label={`标记 ${m.name} 为当前在用`}
                          onClick={() => toggleInUse(m.id)}
                          className={`rounded p-1 ${active ? "text-amber-500" : "text-muted-foreground/40 hover:text-foreground"}`}
                        >
                          <Star className={`h-3.5 w-3.5 ${active ? "fill-current" : ""}`} />
                        </button>
                      </td>
                      <td className="py-2 pr-3 font-medium text-muted-foreground">{m.vendor}</td>
                      <td className="py-2 pr-3">
                        <div className="font-medium text-foreground">{m.name}</div>
                        <div className="text-[11px] text-muted-foreground">{m.id}</div>
                      </td>
                      <td className="py-2 pr-3 text-muted-foreground">{fmtCtx(m.context_length)}</td>
                      <td className="py-2 pr-3 font-mono">{fmtPrice(m.input_usd_per_1m, "$")}</td>
                      <td className="py-2 pr-3 font-mono">{fmtPrice(m.output_usd_per_1m, "$")}</td>
                      <td className="py-2 pr-3 font-mono text-muted-foreground">{fmtPrice(m.input_cny_per_1m, "¥")}</td>
                      <td className="py-2 font-mono text-muted-foreground">{fmtPrice(m.output_cny_per_1m, "¥")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
