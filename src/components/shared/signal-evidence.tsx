import type { SignalView } from "@/server/services/dailyView";

type Evidence = Pick<SignalView, "metadataPending" | "sourceStatus" | "sourceReason" | "sourceCheckedAt" | "historicalLimitation">;

export function SignalEvidence({ item }: { item: Evidence }) {
  return (
    <div className="mt-2 text-xs text-muted-foreground">
      <div className="flex flex-wrap gap-2">
        <span className="rounded bg-muted px-2 py-0.5">
          {item.sourceStatus === "verified_content" ? "原文内容已核验" : `原文待核验 · ${item.sourceStatus}`}
        </span>
        {item.metadataPending && <span className="rounded bg-muted px-2 py-0.5">元数据待补全</span>}
      </div>
      {item.sourceReason && <p className="mt-1">{item.sourceReason}</p>}
      {item.sourceCheckedAt && <p className="mt-1">核验时间 {item.sourceCheckedAt}</p>}
      {item.historicalLimitation && <p className="mt-1">{item.historicalLimitation}</p>}
    </div>
  );
}
