import Link from "next/link";
import { groupArtifactsForCoverage, listArtifacts, listArtifactsGrouped } from "@/server/services/artifacts";
import { ArtifactBoard } from "@/components/library/artifact-board";

export const dynamic = "force-dynamic";

type PortfolioTab = "all" | "thinking" | "product";

function matchesTab(
  artifact: { proofArtifact: string | null; title: string; description: string | null },
  tab: PortfolioTab
): boolean {
  if (tab === "all") return true;
  const hay = `${artifact.proofArtifact ?? ""} ${artifact.title} ${artifact.description ?? ""}`.toLowerCase();
  const isProduct = /(demo|prototype|mvp|product|app|tool|workflow|产品|原型|构想|工具)/.test(hay);
  return tab === "product" ? isProduct : !isProduct;
}

export default async function ArtifactsPage({
  searchParams
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab: tabParam } = await searchParams;
  const activeTab: PortfolioTab =
    tabParam === "thinking" || tabParam === "product" ? tabParam : "all";

  const [grouped, all] = await Promise.all([listArtifactsGrouped(), listArtifacts()]);
  const filteredAll = all.filter((a) => matchesTab(a, activeTab));
  const filteredGrouped = Object.fromEntries(
    Object.entries(grouped).map(([status, items]) => [
      status,
      items.filter((a) => matchesTab(a, activeTab))
    ])
  ) as typeof grouped;
  const { portfolioReady } = groupArtifactsForCoverage(filteredAll);

  const tabs: Array<{ key: PortfolioTab; label: string; href: string }> = [
    { key: "all", label: `全部成熟输出 (${all.length})`, href: "/library/artifacts" },
    { key: "thinking", label: "Thinking · 深度文章", href: "/library/artifacts?tab=thinking" },
    { key: "product", label: "Product · 完整产品构想", href: "/library/artifacts?tab=product" }
  ];

  return (
    <section className="mx-auto flex w-full max-w-[100rem] flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">
            Workspace · Portfolio
          </p>
          <h2 className="mt-2 text-3xl font-semibold text-foreground">Portfolio</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            我的成熟输出：仅保留 Thinking（深度文章）与 Product（完整产品构想）两条主线，随手想法统一留在 Memo。
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {tabs.map((t) => (
            <Link
              key={t.key}
              href={t.href as never}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                activeTab === t.key
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
            </Link>
          ))}
        </div>
      </div>
      <ArtifactBoard grouped={filteredGrouped} portfolioReady={portfolioReady} />
    </section>
  );
}
