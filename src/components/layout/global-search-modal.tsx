"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, X } from "lucide-react";
import type { GlobalSearchResult } from "@/server/services/globalSearch";

const KIND_LABELS: Record<GlobalSearchResult["kind"], string> = {
  daily_report: "日报",
  archive_report: "周/月报",
  signal: "信号",
  podcast: "播客",
  raw_backup: "历史 Raw"
};

export function GlobalSearchModal() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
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
              <Search className="h-4 w-4 text-muted-foreground" />
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(event) => {
                  const next = event.target.value;
                  setQuery(next);
                  if (!next.trim()) setResults([]);
                }}
                placeholder="搜索全部日/周/月报、入选与静音信号、播客摘要、标签…"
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

            <div className="flex items-center justify-between border-b border-border bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={includeRawBackups}
                  onChange={(event) => setIncludeRawBackups(event.target.checked)}
                />
                <span>含历史 `backups/raw-*` 只读穿透检索（不写入数据库）</span>
              </label>
              <span>{loading ? "检索中…" : results.length > 0 ? `${results.length} 条匹配` : ""}</span>
            </div>

            <div className="max-h-[60vh] overflow-y-auto p-2">
              {!query.trim() ? (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  输入关键词或点击信号上的标签即可跨日报、静音层与播客全文检索。
                </p>
              ) : results.length === 0 && !loading ? (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  未找到包含「{query}」的记录。
                </p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {results.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          router.push(item.href as never);
                        }}
                        className="w-full rounded-lg px-3 py-2.5 text-left transition hover:bg-muted"
                      >
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                            {KIND_LABELS[item.kind]}
                          </span>
                          {item.date && <span>{item.date}</span>}
                          {item.meta && <span>· {item.meta}</span>}
                        </div>
                        <p className="mt-1 text-sm font-medium text-foreground">{item.title}</p>
                        {item.snippet && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{item.snippet}</p>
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
