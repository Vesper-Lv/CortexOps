import type { SignalView } from "@/server/services/dailyView";

export type ReadingControls = {
  reviewedIds: Set<string>;
  pending: boolean;
  onReviewedChange: (id: string, version: string | undefined) => void;
  onSetMembership: (id: string, state: "selected" | "not_selected") => void;
};

const AI_READING_LABELS: Record<string, string> = {
  selected: "AI 原始建议入选",
  candidate: "AI 原始建议候选",
  not_selected: "AI 原始建议未入选"
};

export function ReadingItemState({ item, selected }: { item: SignalView; selected: boolean }) {
  const aiLabel = AI_READING_LABELS[item.aiReadingPackStatus] ?? "AI 推荐状态未记录";
  const changed = item.aiReadingPackStatus !== "unknown"
    && (item.aiReadingPackStatus === "selected") !== selected;
  const pendingLabel = changed ? "人工草稿待确认" : "待确认";
  const humanLabels: Record<string, string> = {
    pending: pendingLabel,
    changed: "已确认人工调整",
    confirmed: "已确认"
  };
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {aiLabel} · 当前{selected ? "入选" : "未入选"} · {humanLabels[item.humanStatus] ?? item.humanStatus}
    </p>
  );
}

export function ReadingItemActions({ item, selected, controls }: { item: SignalView; selected: boolean; controls?: ReadingControls }) {
  if (!controls || !item.id) return null;
  const id = item.id;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
      <button
        type="button"
        disabled={controls.pending}
        className="rounded border border-border px-3 py-1.5 disabled:opacity-50"
        onClick={() => controls.onSetMembership(id, selected ? "not_selected" : "selected")}
      >
        {selected ? "移出阅读包" : "加入阅读包"}
      </button>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          aria-label={`${item.title} · 本次已审阅`}
          checked={controls.reviewedIds.has(id)}
          disabled={controls.pending || !item.reviewVersion}
          onChange={(event) => controls.onReviewedChange(id, event.target.checked ? item.reviewVersion : undefined)}
        />
        本次已审阅
      </label>
    </div>
  );
}
