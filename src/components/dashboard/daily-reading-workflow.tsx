"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ReadingPack } from "./reading-pack";
import { RemainingLinks } from "./remaining-links";
import { confirmReviewedReadingAction, setDailyReadingMembershipAction } from "@/server/actions/reviewActions";
import type { SignalView } from "@/server/services/dailyView";

const shanghaiDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

export function DailyReadingWorkflow({ date, items, remaining }: { date: string; items: SignalView[]; remaining: SignalView[] }) {
  const [reviewedVersions, setReviewedVersions] = useState<Map<string, string>>(new Map());
  const [refreshing, startTransition] = useTransition();
  const [saving, setSaving] = useState(false);
  const pending = saving || refreshing;
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const router = useRouter();
  const selectedIds = new Set(items.map((item) => item.id));
  const scope = [...items, ...remaining].filter((item) =>
    item.id && item.reviewVersion && reviewedVersions.get(item.id) === item.reviewVersion
  );
  const reviewedIds = new Set(scope.flatMap((item) => item.id ? [item.id] : []));

  function setReviewed(id: string, version: string | undefined) {
    setReviewedVersions((previous) => {
      const next = new Map(previous);
      if (version) next.set(id, version);
      else next.delete(id);
      return next;
    });
  }

  async function setMembership(id: string, state: "selected" | "not_selected") {
    setError("");
    setSaving(true);
    try {
      const result = await setDailyReadingMembershipAction(date, [id], state);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setReviewed(id, undefined);
      setMessage("阅读选择草稿已保存。请审阅更新后的条目，再勾选确认。");
      startTransition(() => router.refresh());
    } catch {
      setError("草稿保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  async function confirmReviewed() {
    const ids = [...reviewedIds];
    const versions = Object.fromEntries([...reviewedVersions].filter(([id]) => reviewedIds.has(id)));
    setError("");
    setSaving(true);
    try {
      const result = await confirmReviewedReadingAction(date, ids, versions);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setReviewedVersions(new Map());
      setMessage(`已确认 ${result.confirmed} 条决定，按当前提交时间记录。`);
      startTransition(() => router.refresh());
    } catch {
      setError("确认失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  const controls = { reviewedIds, pending, onReviewedChange: setReviewed, onSetMembership: setMembership };
  return (
    <section className="flex flex-col gap-6">
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xl font-semibold text-foreground">今日 30 分钟阅读包 · 当前 {items.length} 条</h3>
          <a href="#daily-reading-adjustments" className="text-sm font-medium text-primary underline">添加或调整阅读条目</a>
        </div>
        {date < shanghaiDate.format(new Date()) && (
          <p className="mb-3 text-sm text-muted-foreground">
            正在审阅历史内容，内容日期为 <time dateTime={date}>{date}</time>。本次审阅在当前进行，确认按实际提交时间记录。
          </p>
        )}
        {items.length > 0 ? <ReadingPack items={items} controls={controls} /> : (
          <p className="rounded-md border border-dashed border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
            今日阅读包为空。可在下方当日完整清单中选择条目，查看证据后加入草稿。
          </p>
        )}
      </div>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <RemainingLinks items={remaining} controls={controls} />
      <div className="rounded-md border border-border bg-surface p-4">
        <h3 className="font-semibold">确认本次已审阅决定 · {date} · {scope.length} 条</h3>
        <p className="mt-2 text-sm text-muted-foreground">勾选已审阅条目后核对下列范围。确认将保存阅读选择与分类决定，并同步候选池。</p>
        {scope.length > 0 && <ul className="my-3 space-y-1 text-sm">{scope.map((item) => (
          <li key={item.id}>{item.title} · {selectedIds.has(item.id) ? "保留在阅读包" : "保留在未入选清单"}</li>
        ))}</ul>}
        <button type="button" disabled={pending || scope.length === 0} onClick={confirmReviewed} className="mt-3 rounded-md border border-border px-4 py-2 text-sm font-medium disabled:opacity-50">
          确认上述 {scope.length} 条决定
        </button>
      </div>
    </section>
  );
}
