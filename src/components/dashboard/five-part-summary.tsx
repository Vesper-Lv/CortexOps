import { isPlanBSections, type FivePartSection } from "@/server/importers/dailyReportParser";
import { MarkdownBody } from "@/components/shared/markdown-body";

export function FivePartSummary({ sections }: { sections: FivePartSection[] }) {
  const hasContent = sections.some((section) => section.content.trim().length > 0);
  const isPlanB = isPlanBSections(sections);

  if (!hasContent) {
    return (
      <p className="rounded-md border border-dashed border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        {isPlanB ? "30 秒早报暂无结构化内容。" : "五段式日报暂无结构化内容。"}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {sections.map((section) => (
        <div key={section.key} className="rounded-lg border border-border bg-surface p-4 shadow-sm">
          <h4 className="text-sm font-semibold text-foreground">{section.label}</h4>
          {isPlanB ? (
            <div className="mt-2 text-sm leading-6 text-foreground/90">
              <MarkdownBody markdown={section.content} />
            </div>
          ) : (
            <p className="mt-2 text-sm leading-6 text-muted-foreground">{section.content}</p>
          )}
        </div>
      ))}
    </div>
  );
}
