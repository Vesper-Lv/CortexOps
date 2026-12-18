"use client";

import { useState, useTransition } from "react";
import { Pencil, Plus, RefreshCw } from "lucide-react";
import {
  activateFocusRuleAction,
  archiveFocusRuleAction,
  extendFocusRuleAction,
  pauseFocusRuleAction,
  reloadFocusPolicyAction,
  saveFocusRuleAction,
  type FocusRuleActionResult
} from "@/server/actions/focusRuleActions";
import { buildImpactPreview, type FocusRuleItem } from "@/shared/focusRules";
import { notifyUndoPushed } from "@/shared/undoBus";

type DraftForm = {
  focusId: string;
  name: string;
  description: string;
  status: string;
  priorityBoost: string;
  sourceTypesText: string;
  contentTagsText: string;
  candidatePoolBoostText: string;
  appliesToText: string;
  startDate: string;
  endDate: string;
  notes: string;
  isNew: boolean;
};

function ruleToDraft(rule: FocusRuleItem): DraftForm {
  return {
    focusId: rule.focusId,
    name: rule.name,
    description: rule.description,
    status: rule.status,
    priorityBoost: rule.priorityBoost,
    sourceTypesText: rule.sourceTypes.join(", "),
    contentTagsText: rule.contentTags.join(", "),
    candidatePoolBoostText: rule.candidatePoolBoost.join(", "),
    appliesToText: rule.appliesTo.join(", "),
    startDate: rule.startDate,
    endDate: rule.endDate ?? "",
    notes: rule.notes ?? "",
    isNew: false
  };
}

function emptyDraft(): DraftForm {
  const today = new Date().toISOString().slice(0, 10);
  return {
    focusId: `focus-${today.replace(/-/g, "")}`,
    name: "",
    description: "",
    status: "active",
    priorityBoost: "high",
    sourceTypesText: "official blog, X / social post, podcast",
    contentTagsText: "business model, GTM, 2B",
    candidatePoolBoostText: "product",
    appliesToText: "daily_ai_pm, weekly_execution_review, monthly_review",
    startDate: today,
    endDate: "",
    notes: "",
    isNew: true
  };
}

function splitList(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function FocusRuleList({ rules }: { rules: FocusRuleItem[] }) {
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<DraftForm | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");

  const runAction = (fn: () => Promise<FocusRuleActionResult>) => {
    setErrorMessage("");
    startTransition(() => {
      void fn().then((res) => {
        if (res.ok) {
          setStatusMessage(res.message);
          notifyUndoPushed(res.undo);
        } else {
          setErrorMessage(res.message);
        }
      });
    });
  };

  const submitDraft = () => {
    if (!draft) return;
    runAction(async () => {
      const res = await saveFocusRuleAction({
        focusId: draft.focusId,
        name: draft.name,
        description: draft.description,
        status: draft.status,
        priorityBoost: draft.priorityBoost,
        sourceTypes: splitList(draft.sourceTypesText),
        contentTags: splitList(draft.contentTagsText),
        candidatePoolBoost: splitList(draft.candidatePoolBoostText),
        appliesTo: splitList(draft.appliesToText),
        startDate: draft.startDate,
        endDate: draft.endDate.trim() || null,
        notes: draft.notes.trim() || null
      });
      if (res.ok) setDraft(null);
      return res;
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => setDraft(emptyDraft())}
          className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          新建规则
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => runAction(() => reloadFocusPolicyAction())}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          从 focus-policy.md 重新加载
        </button>
      </div>

      {statusMessage && (
        <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {errorMessage}
        </p>
      )}

      {draft && (
        <div className="rounded-xl border border-primary/40 bg-surface p-4 shadow-sm">
          <h3 className="text-sm font-semibold text-foreground">
            {draft.isNew ? "新建 Focus Rule" : `编辑规则：${draft.name}`}
          </h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">规则 ID (focus_id)</span>
              <input
                type="text"
                value={draft.focusId}
                disabled={!draft.isNew}
                onChange={(e) => setDraft({ ...draft, focusId: e.target.value })}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm disabled:opacity-60"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">规则名称</span>
              <input
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="例如：Commercialization & GTM Teardown"
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs sm:col-span-2">
              <span className="font-medium text-foreground">规则说明</span>
              <textarea
                rows={2}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">优先级加权 (priority_boost)</span>
              <select
                value={draft.priorityBoost}
                onChange={(e) => setDraft({ ...draft, priorityBoost: e.target.value })}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              >
                <option value="high">high</option>
                <option value="medium">medium</option>
                <option value="low">low</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">到期日 (YYYY-MM-DD，留空为长期)</span>
              <input
                type="text"
                value={draft.endDate}
                onChange={(e) => setDraft({ ...draft, endDate: e.target.value })}
                placeholder="例如：2027-02-05 或留空"
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">关注标签（逗号分隔）</span>
              <input
                type="text"
                value={draft.contentTagsText}
                onChange={(e) => setDraft({ ...draft, contentTagsText: e.target.value })}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">候选池加权（逗号分隔）</span>
              <input
                type="text"
                value={draft.candidatePoolBoostText}
                onChange={(e) => setDraft({ ...draft, candidatePoolBoostText: e.target.value })}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">适用自动化（逗号分隔）</span>
              <input
                type="text"
                value={draft.appliesToText}
                onChange={(e) => setDraft({ ...draft, appliesToText: e.target.value })}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">来源类型（逗号分隔）</span>
              <input
                type="text"
                value={draft.sourceTypesText}
                onChange={(e) => setDraft({ ...draft, sourceTypesText: e.target.value })}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              />
            </label>
          </div>
          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={submitDraft}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              保存并写回 focus-policy.md
            </button>
            <button
              type="button"
              onClick={() => setDraft(null)}
              className="rounded-md border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {rules.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-muted/20 p-6 text-center text-sm text-muted-foreground">
          暂无 Focus Rules。可点击上方「从 focus-policy.md 重新加载」或「新建规则」。
        </p>
      ) : (
        <ul className="flex flex-col gap-4">
          {rules.map((rule) => {
            const impact = buildImpactPreview(rule);
            return (
              <li key={rule.id} className="rounded-xl border border-border bg-surface p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-foreground">{rule.name}</h3>
                    <p className="mt-1 text-sm text-muted-foreground">{rule.description}</p>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <span
                      className={`rounded-full px-2 py-0.5 capitalize ${
                        rule.isEffective ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {rule.status}
                      {rule.isEffective ? " · effective" : ""}
                    </span>
                    <span className="rounded-full bg-muted px-2 py-0.5">{rule.priorityBoost} boost</span>
                  </div>
                </div>

                <dl className="mt-3 grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
                  <div>
                    <dt className="font-medium text-foreground">Tags</dt>
                    <dd>{rule.contentTags.join(", ") || "—"}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-foreground">Pool boost</dt>
                    <dd>{rule.candidatePoolBoost.join(", ") || "—"}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-foreground">Applies to</dt>
                    <dd>{rule.appliesTo.join(", ") || "—"}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-foreground">Window</dt>
                    <dd>
                      {rule.startDate} → {rule.endDate ?? "长期生效"}
                    </dd>
                  </div>
                </dl>

                <div className="mt-3 rounded-md bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">Impact preview</p>
                  <ul className="mt-1 list-disc pl-4">
                    {impact.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => setDraft(ruleToDraft(rule))}
                    className="inline-flex items-center gap-1 rounded border border-border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                  >
                    <Pencil className="h-3 w-3" />
                    编辑
                  </button>
                  {rule.status === "active" ? (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => runAction(() => pauseFocusRuleAction(rule.focusId))}
                      className="rounded border border-border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
                    >
                      暂停
                    </button>
                  ) : rule.status === "paused" || rule.status === "expired" ? (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => runAction(() => activateFocusRuleAction(rule.focusId))}
                      className="rounded border border-border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
                    >
                      激活
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      const next = prompt("新的到期日 (YYYY-MM-DD):", rule.endDate ?? "");
                      if (next) runAction(() => extendFocusRuleAction(rule.focusId, next));
                    }}
                    className="rounded border border-border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
                  >
                    延期
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => runAction(() => archiveFocusRuleAction(rule.focusId))}
                    className="rounded border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
                  >
                    归档
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
