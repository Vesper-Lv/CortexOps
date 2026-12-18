import { FocusRuleList } from "@/components/settings/focus-rule-list";
import {
  listFocusRules,
  refreshExpiredFocusRules,
  reloadFocusPolicyFromDisk
} from "@/server/services/focusRules";

export const dynamic = "force-dynamic";

export default async function FocusRulesPage() {
  await refreshExpiredFocusRules();
  let rules = await listFocusRules();
  if (rules.length === 0) {
    const reloaded = await reloadFocusPolicyFromDisk();
    if (reloaded.imported > 0) {
      await refreshExpiredFocusRules();
      rules = await listFocusRules();
    }
  }

  const active = rules.filter((r) => r.status === "active").length;
  const paused = rules.filter((r) => r.status === "paused").length;
  const expired = rules.filter((r) => r.status === "expired").length;

  return (
    <section className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">Attention layer</p>
        <h2 className="mt-2 text-3xl font-semibold text-foreground">Focus Rules</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          在 Web 端直接新建、编辑、暂停或延期规则，保存后自动原子写回底层 <code>docs/focus-policy.md</code>，供下次日/周/月报直接生效。
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          Active {active} · Paused {paused} · Expired {expired}
        </p>
      </div>
      <FocusRuleList rules={rules} />
    </section>
  );
}
