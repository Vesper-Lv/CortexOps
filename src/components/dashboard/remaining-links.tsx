import { useState } from "react";
import type { SignalView } from "@/server/services/dailyView";
import { SignalEvidence } from "@/components/shared/signal-evidence";
import { ReadingItemActions, ReadingItemState, type ReadingControls } from "./reading-item-actions";

export function RemainingLinks({ items, controls }: { items: SignalView[]; controls?: ReadingControls }) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const visibleItems = search ? items.filter((item) =>
    [item.title, item.url, item.summary, item.exclusionReason, item.readReason,
      item.priorityRationale, item.poolRationale, item.sourceReason]
      .some((value) => value?.toLowerCase().includes(search))
  ) : items;

  return (
    <section id="daily-reading-adjustments" className="scroll-mt-6">
      <h3 className="mb-3 text-xl font-semibold text-foreground">调整阅读包 · 全部未入选记录 {items.length} 条</h3>
      <p className="mb-3 text-sm text-muted-foreground">可从当日已收集记录中补充阅读，包括 P2、归档建议和待核验条目。</p>
      {items.length > 0 && (
        <label className="mb-3 block text-sm font-medium">
          搜索未入选记录
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="标题、来源网址、摘要或理由"
            className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-2"
          />
        </label>
      )}
      {items.length === 0 && <p className="text-sm text-muted-foreground">当日记录已全部加入阅读包。</p>}
      {items.length > 0 && search && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          {visibleItems.length > 0 ? `找到 ${visibleItems.length} 条记录` : "没有匹配的记录。清空搜索可查看全部未入选记录。"}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {visibleItems.map((item) => (
          <li key={item.id ?? items.indexOf(item)} className="rounded-md border border-border bg-surface p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {item.priority && <span className="rounded bg-muted px-2 py-0.5">{item.priority}</span>}
              {item.pool && <span className="rounded bg-muted px-2 py-0.5">{item.pool}</span>}
            </div>
            <a href={item.url} target="_blank" rel="noreferrer" className="mt-1 block font-medium text-foreground hover:underline">
              {item.title}
            </a>
            <ReadingItemState item={item} selected={false} />
            <SignalEvidence item={item} />
            <details className="mt-2 text-muted-foreground">
              <summary className="cursor-pointer">摘要与 AI 初始判断</summary>
              <p className="mt-1">{item.summary || "来源摘要待补全，可先查看原始链接。"}</p>
              <p className="mt-1">
                AI 初始判断 · {item.exclusionReason || item.readReason || "未记录具体入选或排除理由"}
              </p>
            </details>
            <ReadingItemActions item={item} selected={false} controls={controls} />
          </li>
        ))}
      </ul>
    </section>
  );
}
