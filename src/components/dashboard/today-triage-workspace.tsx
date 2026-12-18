"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, ExternalLink, Keyboard, RotateCcw, ThumbsDown, ThumbsUp } from "lucide-react";
import { ContentTagChips } from "@/components/shared/content-tag-chips";
import {
  finalizeAllTodayAction,
  quickTriageAction,
  undoTriageAction
} from "@/server/actions/triageActions";
import type { NegativeReason } from "@/server/services/behaviorEvent";
import type { SignalView, SourceBucket } from "@/server/services/dailyView";

type UndoToastState = {
  eventId: string;
  message: string;
};

const SOURCE_FILTERS: Array<{ key: "all" | SourceBucket; label: string }> = [
  { key: "all", label: "全部" },
  { key: "x", label: "X" },
  { key: "industry", label: "行业" },
  { key: "open_source", label: "开源" }
];

const NEGATIVE_REASONS: Array<{ key: NegativeReason; label: string; hint: string }> = [
  { key: "topic_not_interested", label: "方向不关注", hint: "正常降权标签" },
  { key: "too_shallow", label: "内容太浅", hint: "0.3× 轻降权" },
  { key: "low_source_quality", label: "源质量低", hint: "仅降权来源，不伤标签" }
];

const POOL_BADGE: Record<string, string> = {
  product: "产品池",
  engineering: "工程池",
  paper: "论文池",
  archive: "归档",
  drop: "丢弃"
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  if (target.closest('[role="dialog"]')) return true;
  return false;
}

export function TodayTriageWorkspace({
  date,
  shortlist,
  muted
}: {
  date: string;
  shortlist: SignalView[];
  muted: SignalView[];
}) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [sourceFilter, setSourceFilter] = useState<"all" | SourceBucket>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set());
  const [openDislikeId, setOpenDislikeId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<UndoToastState | null>(null);
  const [error, setError] = useState("");
  const [confirmBatchStep, setConfirmBatchStep] = useState(false);
  const [mutedSearch, setMutedSearch] = useState("");
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEventIdRef = useRef<string | null>(null);

  const visibleShortlist = useMemo(() => {
    if (sourceFilter === "all") return shortlist;
    return shortlist.filter((item) => item.sourceBucket === sourceFilter);
  }, [shortlist, sourceFilter]);

  const processedCount = useMemo(
    () => shortlist.filter((item) => item.humanStatus !== "pending").length,
    [shortlist]
  );
  const pendingShortlistCount = shortlist.length - processedCount;
  const progressPct = shortlist.length > 0 ? Math.round((processedCount / shortlist.length) * 100) : 100;

  const visibleMuted = useMemo(() => {
    const q = mutedSearch.trim().toLowerCase();
    const filteredBySource =
      sourceFilter === "all" ? muted : muted.filter((m) => m.sourceBucket === sourceFilter);
    if (!q) return filteredBySource;
    return filteredBySource.filter((item) =>
      [item.title, item.summary, item.sourceName, ...(item.contentTags ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }, [muted, mutedSearch, sourceFilter]);

  const showUndoToast = useCallback((eventId: string, message: string) => {
    lastEventIdRef.current = eventId;
    setToast({ eventId, message });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast((curr) => (curr?.eventId === eventId ? null : curr));
    }, 5000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const clampedActiveIndex =
    visibleShortlist.length > 0 ? Math.min(activeIndex, visibleShortlist.length - 1) : 0;

  const markRead = useCallback((id?: string) => {
    if (!id) return;
    setReadIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const handleAssignPool = useCallback(
    async (signalId: string, pool: "product" | "engineering" | "paper") => {
      setError("");
      setOpenDislikeId(null);
      setBusyId(signalId);
      try {
        const res = await quickTriageAction({ signalId, action: "pool_assign", pool });
        if (!res.ok) {
          setError(res.message);
          return;
        }
        showUndoToast(res.eventId, res.label);
        startTransition(() => router.refresh());
      } finally {
        setBusyId(null);
      }
    },
    [router, showUndoToast]
  );

  const handleLike = useCallback(
    async (signalId: string) => {
      setError("");
      setOpenDislikeId(null);
      setBusyId(signalId);
      try {
        const res = await quickTriageAction({ signalId, action: "like" });
        if (!res.ok) {
          setError(res.message);
          return;
        }
        showUndoToast(res.eventId, res.label);
        startTransition(() => router.refresh());
      } finally {
        setBusyId(null);
      }
    },
    [router, showUndoToast]
  );

  const handleDislike = useCallback(
    async (signalId: string, reason: NegativeReason) => {
      setError("");
      setOpenDislikeId(null);
      setBusyId(signalId);
      try {
        const res = await quickTriageAction({
          signalId,
          action: "dislike_skip",
          negativeReason: reason
        });
        if (!res.ok) {
          setError(res.message);
          return;
        }
        showUndoToast(res.eventId, res.label);
        startTransition(() => router.refresh());
      } finally {
        setBusyId(null);
      }
    },
    [router, showUndoToast]
  );

  const handleUndo = useCallback(
    async (explicitEventId?: string) => {
      const targetId = explicitEventId ?? toast?.eventId ?? lastEventIdRef.current;
      if (!targetId) return;
      setError("");
      const res = await undoTriageAction(targetId);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      if (lastEventIdRef.current === targetId) lastEventIdRef.current = null;
      setToast(null);
      startTransition(() => router.refresh());
    },
    [router, toast?.eventId]
  );

  const handleBatchConfirm = useCallback(async () => {
    setError("");
    setBusyId("batch");
    try {
      const res = await finalizeAllTodayAction(date);
      setConfirmBatchStep(false);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      startTransition(() => router.refresh());
    } finally {
      setBusyId(null);
    }
  }, [date, router]);

  // Two-hand zero-memorization keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
        if (isEditableTarget(event.target)) return;
        if (toast?.eventId || lastEventIdRef.current) {
          event.preventDefault();
          void handleUndo();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (visibleShortlist.length === 0) return;

      const current = visibleShortlist[clampedActiveIndex];
      const key = event.key.toLowerCase();

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setOpenDislikeId(null);
        setActiveIndex((idx) => Math.min(visibleShortlist.length - 1, idx + 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setOpenDislikeId(null);
        setActiveIndex((idx) => Math.max(0, idx - 1));
      } else if (event.key === "Enter" && current?.url) {
        event.preventDefault();
        markRead(current.id);
        window.open(current.url, "_blank", "noopener,noreferrer");
      } else if (key === "1" && current?.id) {
        event.preventDefault();
        void handleAssignPool(current.id, "product");
      } else if (key === "2" && current?.id) {
        event.preventDefault();
        void handleAssignPool(current.id, "engineering");
      } else if (key === "3" && current?.id) {
        event.preventDefault();
        void handleAssignPool(current.id, "paper");
      } else if (key === "s" && current?.id) {
        event.preventDefault();
        void handleLike(current.id);
      } else if (key === "x" && current?.id) {
        event.preventDefault();
        setOpenDislikeId((prev) => (prev === current.id ? null : current.id!));
      } else if (event.key === "Escape") {
        setOpenDislikeId(null);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clampedActiveIndex, handleAssignPool, handleLike, handleUndo, markRead, toast?.eventId, visibleShortlist]);

  return (
    <section className="flex flex-col gap-5">
      {/* Progress bar + Source filter pills + Batch confirm */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-lg font-semibold text-foreground">
              今日决策队列 · {shortlist.length} 条
            </h3>
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
              已处理 {processedCount} / {shortlist.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {SOURCE_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => {
                  setSourceFilter(f.key);
                  setActiveIndex(0);
                }}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  sourceFilter === f.key
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:text-foreground"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Keyboard className="h-3.5 w-3.5" />
            右手 <kbd className="rounded bg-muted px-1">↑</kbd>
            <kbd className="rounded bg-muted px-1">↓</kbd> 切卡 ·{" "}
            <kbd className="rounded bg-muted px-1">Enter</kbd> 打开 ｜ 左手{" "}
            <kbd className="rounded bg-muted px-1">1</kbd>产品{" "}
            <kbd className="rounded bg-muted px-1">2</kbd>工程{" "}
            <kbd className="rounded bg-muted px-1">3</kbd>论文 ·{" "}
            <kbd className="rounded bg-muted px-1">S</kbd>赞 ·{" "}
            <kbd className="rounded bg-muted px-1">X</kbd>跳过 ·{" "}
            <kbd className="rounded bg-muted px-1">⌘Z</kbd>撤回
          </span>

          {pendingShortlistCount > 0 && (
            <div className="flex items-center gap-2">
              {!confirmBatchStep ? (
                <button
                  type="button"
                  disabled={busyId !== null || refreshing}
                  onClick={() => setConfirmBatchStep(true)}
                  className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
                >
                  全部确定（待确认 {pendingShortlistCount} 条）
                </button>
              ) : (
                <div className="flex items-center gap-1.5 rounded-md border border-primary/40 bg-primary/5 px-2.5 py-1">
                  <span className="text-xs text-foreground">
                    确认按当前建议批量提交 {pendingShortlistCount} 条？
                  </span>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void handleBatchConfirm()}
                    className="rounded bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground"
                  >
                    确认提交
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmBatchStep(false)}
                    className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    取消
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {/* Shortlist cards (hard-capped <= 10 by backend) */}
      {visibleShortlist.length === 0 ? (
        <p className="rounded-md border border-dashed border-border bg-muted/30 px-4 py-6 text-center text-sm text-muted-foreground">
          当前筛选下暂无决策队列条目。
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {visibleShortlist.map((item, idx) => {
            const isFocused = idx === clampedActiveIndex;
            const isRead = item.id ? readIds.has(item.id) : false;
            const isDone = item.humanStatus !== "pending";
            const isBusy = busyId === item.id;
            const priorityLine = item.priorityRationale || item.readReason;

            return (
              <li
                key={item.id ?? idx}
                onClick={() => setActiveIndex(idx)}
                className={`relative rounded-xl border p-4 transition ${
                  isFocused
                    ? "border-primary/60 bg-surface ring-2 ring-primary/15"
                    : "border-border bg-surface hover:border-foreground/20"
                } ${isRead || isDone ? "opacity-80" : ""}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-primary/10 px-2 py-0.5 font-semibold text-primary">
                      {item.priority || "P1"}
                    </span>
                    <span className="rounded bg-muted px-2 py-0.5 font-medium text-foreground/80">
                      {item.sourceName}
                    </span>
                    <span className="rounded bg-muted px-2 py-0.5">
                      建议：{POOL_BADGE[item.pool] ?? (item.pool || "—")}
                    </span>
                    {isDone && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700">
                        <Check className="h-3 w-3" /> 已处理
                      </span>
                    )}
                    {isRead && !isDone && (
                      <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">已读</span>
                    )}
                  </div>
                  <ContentTagChips tags={item.contentTags} />
                </div>

                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => markRead(item.id)}
                  className={`mt-2 inline-flex items-center gap-1.5 text-base font-semibold hover:underline ${
                    isRead ? "text-muted-foreground" : "text-foreground"
                  }`}
                >
                  <span>{item.title}</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" />
                </a>

                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  {item.summary || "来源摘要待补全，可先点击标题查看原文。"}
                </p>

                <div className="mt-2 space-y-1 text-xs leading-5 text-foreground/80">
                  {priorityLine && (
                    <p>
                      <span className="font-semibold text-foreground">优先级理由：</span>
                      {priorityLine}
                    </p>
                  )}
                  {item.focusDirection && (
                    <p>
                      <span className="font-semibold text-foreground">关注方向：</span>
                      {item.focusDirection}
                    </p>
                  )}
                </div>

                {item.id && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {(["product", "engineering", "paper"] as const).map((pool, pIdx) => {
                      const selected = item.pool === pool && isDone;
                      return (
                        <button
                          key={pool}
                          type="button"
                          disabled={isBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleAssignPool(item.id!, pool);
                          }}
                          className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${
                            selected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-background text-foreground hover:border-primary/50 hover:bg-primary/5"
                          }`}
                        >
                          <span className="opacity-60">{pIdx + 1}</span>
                          <span>入{pool === "product" ? "产品" : pool === "engineering" ? "工程" : "论文"}</span>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleLike(item.id!);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground transition hover:border-emerald-500/50 hover:bg-emerald-500/5 disabled:opacity-50"
                    >
                      <ThumbsUp className="h-3 w-3" />
                      <span>赞</span>
                      <span className="opacity-50">S</span>
                    </button>

                    <div className="relative">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenDislikeId((prev) => (prev === item.id ? null : item.id!));
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-muted-foreground transition hover:border-red-400/60 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                      >
                        <ThumbsDown className="h-3 w-3" />
                        <span>踩·跳过</span>
                        <span className="opacity-50">X</span>
                      </button>

                      {openDislikeId === item.id && (
                        <div
                          className="absolute left-0 top-9 z-20 flex w-60 flex-col gap-1 rounded-lg border border-border bg-background p-1.5 shadow-lg"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {NEGATIVE_REASONS.map((r) => (
                            <button
                              key={r.key}
                              type="button"
                              onClick={() => void handleDislike(item.id!, r.key)}
                              className="flex items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition hover:bg-muted"
                            >
                              <span className="font-medium text-foreground">{r.label}</span>
                              <span className="text-[11px] text-muted-foreground">{r.hint}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* Muted archive layer (collapsed by default) */}
      <details className="rounded-lg border border-border bg-muted/20 p-4">
        <summary className="cursor-pointer select-none text-sm font-medium text-muted-foreground hover:text-foreground">
          静音归档层 · {muted.length} 条（默认折叠，供按需检索或捞回）
        </summary>
        <div className="mt-4 flex flex-col gap-3">
          {muted.length > 0 && (
            <input
              type="search"
              value={mutedSearch}
              onChange={(e) => setMutedSearch(e.target.value)}
              placeholder="在今日静音层中筛选标题、摘要或标签…"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            />
          )}
          <ul className="flex flex-col gap-2">
            {visibleMuted.map((item, idx) => (
              <li
                key={item.id ?? idx}
                className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-border bg-surface p-3 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="rounded bg-muted px-1.5 py-0.5">{item.priority || "P2"}</span>
                    <span className="rounded bg-muted px-1.5 py-0.5">{item.sourceName}</span>
                    <ContentTagChips tags={item.contentTags} />
                  </div>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 block font-medium text-foreground hover:underline"
                  >
                    {item.title}
                  </a>
                  {item.summary && (
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.summary}</p>
                  )}
                </div>
                {item.id && (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleAssignPool(item.id!, "product")}
                      className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                    >
                      捞入产品
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAssignPool(item.id!, "engineering")}
                      className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                    >
                      捞入工程
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      </details>

      {/* 5-second Undo Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-6 right-6 z-40 flex items-center gap-3 rounded-lg border border-border bg-foreground px-4 py-2.5 text-sm text-background shadow-xl"
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => void handleUndo(toast.eventId)}
            className="inline-flex items-center gap-1 rounded bg-background/15 px-2.5 py-1 text-xs font-semibold text-background transition hover:bg-background/25"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            撤回 (⌘Z)
          </button>
        </div>
      )}
    </section>
  );
}
