import { GlobalSearchModal } from "@/components/layout/global-search-modal";
import { GlobalUndoProvider } from "@/components/layout/global-undo-provider";
import { SectionNav } from "@/components/layout/section-nav";
import { TopNav } from "@/components/layout/top-nav";

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-border bg-background/95 px-5 py-4 backdrop-blur">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                CortexOps
              </p>
              <h1 className="mt-1 text-xl font-semibold tracking-normal text-foreground">
                Vesper&apos;s Workspace
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <GlobalSearchModal />
              <div className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-muted-foreground">
                Gemini 4 Neon
              </div>
            </div>
          </div>
          <nav>
            <TopNav />
          </nav>
        </div>
      </header>
      <div className="mx-auto flex w-full max-w-7xl px-5 py-6">
        <SectionNav />
        <main className="min-w-0 flex-1 pl-6">{children}</main>
      </div>
      <GlobalUndoProvider />
    </div>
  );
}
