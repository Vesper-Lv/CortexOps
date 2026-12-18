import Link from "next/link";
import { ShortcutSettings } from "@/components/settings/shortcut-settings";

export default function SettingsPage() {
  return (
    <section className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">
          System configuration
        </p>
        <h2 className="mt-2 text-3xl font-semibold text-foreground">General</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          管理工作台快捷键偏好、注意力策略入口与运行引擎概览。
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-surface p-4">
          <p className="text-xs text-muted-foreground">默认生成模型</p>
          <p className="mt-1.5 text-base font-semibold text-foreground">Gemini 4 Neon</p>
          <p className="mt-0.5 text-xs text-muted-foreground">日/周/月报统一由 agy CLI 执行</p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4">
          <p className="text-xs text-muted-foreground">注意力规则</p>
          <p className="mt-1.5 text-base font-semibold text-foreground">
            <Link href="/settings/focus-rules" className="hover:underline">
              Focus Rules →
            </Link>
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">支持在线编辑并同步写回 focus-policy.md</p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4">
          <p className="text-xs text-muted-foreground">运行健康监控</p>
          <p className="mt-1.5 text-base font-semibold text-foreground">
            <Link href={"/settings/system-health" as never} className="hover:underline">
              System Health →
            </Link>
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">引擎状态、信源与偏好权重透视</p>
        </div>
      </div>

      <ShortcutSettings />
    </section>
  );
}
