"use client";

import { useMemo, useState } from "react";
import { ExternalLink, Headphones } from "lucide-react";
import type { PodcastEpisode } from "@/server/services/podcasts";
import { createPodcastMemoAction } from "@/server/actions/memoActions";
import { notifyUndoPushed } from "@/shared/undoBus";

export function PodcastFeed({ episodes }: { episodes: PodcastEpisode[] }) {
  const [selectedShow, setSelectedShow] = useState<string>("all");
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [savedIds, setSavedIds] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const shows = useMemo(() => {
    return [...new Set(episodes.map((e) => e.podcastName))].sort();
  }, [episodes]);

  const visible = useMemo(() => {
    return episodes.filter((ep) => {
      if (dismissedIds.has(ep.id)) return false;
      if (selectedShow !== "all" && ep.podcastName !== selectedShow) return false;
      return true;
    });
  }, [dismissedIds, episodes, selectedShow]);

  async function saveToPool(ep: PodcastEpisode, poolLabel: string) {
    setBusyId(ep.id);
    try {
      const text = `[Podcast · ${ep.podcastName} → ${poolLabel}] ${ep.title}\n${ep.summaryZh.slice(0, 260)}`;
      const receipt = await createPodcastMemoAction({ text, linkedUrl: ep.podwiseUrl || undefined });
      notifyUndoPushed(receipt);
      setSavedIds((prev) => ({ ...prev, [ep.id]: poolLabel }));
    } finally {
      setBusyId(null);
    }
  }

  if (episodes.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-muted/30 px-6 py-12 text-center">
        <Headphones className="mx-auto h-8 w-8 text-muted-foreground" />
        <h3 className="mt-3 text-base font-semibold text-foreground">暂无已同步的播客精华</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          运行 <code>python3 scripts/podwise-sync.py --data-root /Users/jiexinlv/CortexOps</code> 后，15 档播客的中文核心摘要、章节与 Q&amp;A 将自动出现在这里。
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedShow("all")}
          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
            selectedShow === "all"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-muted-foreground hover:text-foreground"
          }`}
        >
          全部节目（{episodes.length - dismissedIds.size}）
        </button>
        {shows.map((show) => (
          <button
            key={show}
            type="button"
            onClick={() => setSelectedShow(show)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition ${
              selectedShow === show
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            }`}
          >
            {show}
          </button>
        ))}
      </div>

      <ul className="flex flex-col gap-4">
        {visible.map((ep) => (
          <li key={ep.id} className="rounded-xl border border-border bg-surface p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-primary/10 px-2 py-0.5 font-semibold text-primary">
                  {ep.podcastName}
                </span>
                <span className="rounded bg-muted px-2 py-0.5 uppercase">{ep.language}</span>
                {ep.publishedAt && <span>{ep.publishedAt}</span>}
                {ep.durationMinutes && <span>· {ep.durationMinutes} min</span>}
              </div>
              {ep.podwiseUrl && (
                <a
                  href={ep.podwiseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  <span>Podwise 原文</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>

            <h3 className="mt-2 text-base font-semibold text-foreground">{ep.title}</h3>

            {ep.summaryZh && (
              <p className="mt-2 text-sm leading-6 text-foreground/90">{ep.summaryZh}</p>
            )}

            {ep.keyTakeaways.length > 0 && (
              <div className="mt-3 rounded-lg bg-muted/40 p-3">
                <p className="text-xs font-semibold text-foreground">关键要点</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-5 text-muted-foreground">
                  {ep.keyTakeaways.map((point, idx) => (
                    <li key={idx}>{point}</li>
                  ))}
                </ul>
              </div>
            )}

            {(ep.chapters.length > 0 || ep.qa.length > 0) && (
              <details className="mt-3 text-xs text-muted-foreground">
                <summary className="cursor-pointer font-medium hover:text-foreground">
                  展开章节（{ep.chapters.length}）与 Q&amp;A（{ep.qa.length}）
                </summary>
                <div className="mt-2 space-y-3 border-t border-border pt-2">
                  {ep.chapters.length > 0 && (
                    <ul className="space-y-1.5">
                      {ep.chapters.map((ch, idx) => (
                        <li key={idx}>
                          <span className="font-semibold text-foreground">
                            {ch.start_time ? `[${ch.start_time}] ` : ""}
                            {ch.title}
                          </span>
                          {ch.summary && <p className="text-muted-foreground">{ch.summary}</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {ep.qa.length > 0 && (
                    <ul className="space-y-2">
                      {ep.qa.map((item, idx) => (
                        <li key={idx} className="rounded bg-muted/30 p-2">
                          <p className="font-semibold text-foreground">Q: {item.question}</p>
                          <p className="mt-0.5 text-muted-foreground">A: {item.answer}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </details>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {savedIds[ep.id] ? (
                <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-700">
                  已记入 Memo（{savedIds[ep.id]}）
                </span>
              ) : (
                <>
                  {(["产品灵感", "工程实践", "论文/认知"] as const).map((label) => (
                    <button
                      key={label}
                      type="button"
                      disabled={busyId === ep.id}
                      onClick={() => void saveToPool(ep, label)}
                      className="rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground transition hover:border-primary/50 hover:bg-primary/5 disabled:opacity-50"
                    >
                      收入{label}
                    </button>
                  ))}
                </>
              )}
              <button
                type="button"
                onClick={() =>
                  setDismissedIds((prev) => {
                    const next = new Set(prev);
                    next.add(ep.id);
                    return next;
                  })
                }
                className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                跳过
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
