"use client";

export function ContentTagChips({ tags }: { tags?: string[] }) {
  if (!tags || tags.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Content tags">
      {tags.slice(0, 2).map((tag) => (
        <button
          key={tag}
          type="button"
          title={`搜索标签：${tag}`}
          onClick={() => {
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("cortexops:open-search", { detail: { query: tag } }));
            }
          }}
          className="rounded-full bg-muted/80 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          {tag}
        </button>
      ))}
    </div>
  );
}
