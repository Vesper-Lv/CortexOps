import type { SignalView } from "@/server/services/dailyView";
import { SignalEvidence } from "@/components/shared/signal-evidence";
import { ReadingItemActions, ReadingItemState, type ReadingControls } from "./reading-item-actions";

export function RemainingLinks({ items, controls }: { items: SignalView[]; controls?: ReadingControls }) {
  return (
    <section id="daily-reading-adjustments" className="scroll-mt-6">
      <h3 className="mb-3 text-xl font-semibold text-foreground">调整阅读包 · 全部未入选记录 {items.length} 条</h3>
      <p className="mb-3 text-sm text-muted-foreground">可从当日已收集记录中补充阅读，包括 P2、归档建议和待核验条目。</p>
      {items.length === 0 && <p className="text-sm text-muted-foreground">当日记录已全部加入阅读包。</p>}
      <ul className="flex flex-col gap-2">
        {items.map((item, idx) => (
          <li key={item.id ?? idx} className="rounded-md border border-border bg-surface p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {item.priority && <span className="rounded bg-muted px-2 py-0.5">{item.priority}</span>}
              {item.pool && <span className="rounded bg-muted px-2 py-0.5">{item.pool}</span>}
            </div>
            <a href={item.url} target="_blank" rel="noreferrer" className="mt-1 block font-medium text-foreground hover:underline">
              {item.title}
            </a>
            <ReadingItemState item={item} selected={false} />
            <SignalEvidence item={item} />
            <p className="mt-1 text-muted-foreground">{item.summary || "来源摘要待补全，可先查看原始链接。"}</p>
            <p className="mt-1 text-muted-foreground">
              AI 初始判断 · {item.exclusionReason || item.readReason || "未记录具体入选或排除理由"}
            </p>
            <ReadingItemActions item={item} selected={false} controls={controls} />
          </li>
        ))}
      </ul>
    </section>
  );
}
