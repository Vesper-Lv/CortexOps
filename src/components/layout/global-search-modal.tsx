"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, X } from "lucide-react";
import type { GlobalSearchResult } from "@/server/services/globalSearch";

type ResultFilter = "all" | "signal" | "podcast" | "archive_report";

const FILTER_TABS: Array<{ key: ResultFilter; label: string }> = [
  { key: "all", label: "全部" },
  { key: "signal", label: "信号" },
  { key: "podcast", label: "播客" },
  { key: "archive_report", label: "周·月报" }
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const trimmed = query.trim();
  if (!trimmed || !text) return <>{text}</>;
  const regex = new RegExp(`(${escapeRegExp(trimmed)})`, "gi");
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, idx) =>
        part.toLowerCase() === trimmed.toLowerCase() ? (
          <mark
            key={idx}
            className="rounded bg-amber-200/80 px-0.5 font-medium text-foreground"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        )
      )}
    </>
  );
}

export function GlobalSearchModal() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ResultFilter>("all");
  const [includeRawBackups, setIncludeRawBackups] = useState(false);
  const [results, setResults] = useState<GlobalSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      } else if (event.key === "Escape" && open) {
        setOpen(false);
      }
    };
    const onCustomOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ query?: string }>).detail;
      if (detail?.query) setQuery(detail.query);
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("cortexops:open-search", onCustomOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("cortexops:open-search", onCustomOpen);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          q: trimmed,
          includeRawBackups: includeRawBackups ? "1" : "0"
        });
        const res = await fetch(`/api/search?${params.toString()}`, { signal: controller.signal });
        if (res.ok) {
          const data = (await res.json()) as { results?: GlobalSearchResult[] };
          setResults(data.results ?? []);
        }
      } catch {
        // ignore abort/network hiccup while typing
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, includeRawBackups]);

  const filteredResults = useMemo(() => {
    if (filter === "all") return results;
    if (filter === "signal") {
      return results.filter((r) => r.kind === "signal" || r.kind === "raw_backup");
    }
    return results.filter((r) => r.kind === filter);
  }, [filter, results]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-muted-foreground transition hover:border-foreground/30 hover:text-foreground"
      >
        <Search className="h-4 w-4" />
        <span>全局搜索</span>
        <kbd className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">⌘K</kbd>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-20 backdrop-blur-xs"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="全局搜索"
            className="w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(event) => {
                  const next = event.target.value;
                  setQuery(next);
                  if (!next.trim()) setResults([]);
                }}
                placeholder="搜索信号、播客精华、周/月报或标签…"
                className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <button
                type="button"
                aria-label="关闭搜索"
                onClick={() => setOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-1.5">
                {FILTER_TABS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setFilter(t.key)}
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition ${
                      filter === t.key
                        ? "bg-primary text-primary-foreground"
                        : "bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={includeRawBackups}
                  onChange={(event) => setIncludeRawBackups(event.target.checked)}
                />
                <span>含原文正文与 `backups/raw-*` 穿透检索</span>
              </label>
            </div>

            <div className="max-h-[60vh] overflow-y-auto p-2">
              {!query.trim() ? (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  输入关键词或点击信号上的标签即可跨信号、静音层、播客与周/月报检索。
                </p>
              ) : filteredResults.length === 0 && !loading ? (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  未找到包含「{query}」的记录。
                </p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {filteredResults.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          router.push(item.href as never);
                        }}
                        className="w-full rounded-lg px-3 py-2.5 text-left transition hover:bg-muted"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          {item.badges.map((badge) => (
                            <span
                              key={badge}
                              className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary"
                            >
                              {badge}
                            </span>
                          ))}
                          {item.date && <span>{item.date}</span>}
                          {item.meta && <span>· {item.meta}</span>}
                        </div>
                        <p className="mt-1 text-sm font-medium text-foreground">
                          <HighlightText text={item.title} query={query} />
                        </p>
                        {item.snippet && (
                          <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted-foreground">
                            <HighlightText text={item.snippet} query={query} />
                          </p>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
