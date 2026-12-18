"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { updateDailyPracticeAction } from "@/server/actions/dailyPracticeActions";
import type { getDailyPractice, PracticeChoice, updateDailyPractice } from "@/server/services/dailyPractice";

const button = "rounded-md border border-border px-3 py-2 text-sm font-medium disabled:opacity-50";

function PracticeDetails({ item, taskId }: { item: PracticeChoice; taskId?: string | null }) {
  return (
    <>
      <h4 className="font-semibold">{item.title}</h4>
      <p className="mt-1 whitespace-pre-wrap text-sm">{item.suggestion ? `练习目标 · ${item.suggestion}` : "练习目标待补充"}</p>
      {item.summary && item.summary !== item.suggestion && <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">来源摘要 · {item.summary}</p>}
      {item.rationale && <p className="mt-2 text-sm text-muted-foreground">推荐与分池依据 · {item.rationale}</p>}
      <p className="mt-2 text-xs text-muted-foreground">
        来源日期 {item.sourceDate}
        {item.url && <> · <a href={item.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">查看来源</a></>}
        {taskId && <> · <Link href={`/dashboard/tasks#task-${taskId}`} className="text-primary underline">已有任务</Link></>}
      </p>
    </>
  );
}

export function PracticePicker({ date, practice }: { date: string; practice: Awaited<ReturnType<typeof getDailyPractice>> }) {
  const { entry, candidates, task } = practice;
  const decision = entry?.decision;
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = saving || refreshing;
  const selected = decision?.status === "draft"
    ? candidates.find((item) => item.id === decision.choice.id)
    : decision ? undefined : candidates[0];
  const recommendations = candidates.slice(0, 3);
  const cards = selected && !recommendations.includes(selected)
    ? [selected, ...recommendations.slice(0, 2)]
    : recommendations;

  async function save(command: Parameters<typeof updateDailyPractice>[2]) {
    setError("");
    setSaving(true);
    try {
      const result = await updateDailyPracticeAction(date, entry?.revision ?? null, command);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      startTransition(() => router.refresh());
    } catch {
      setError("保存练习失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  function choose(candidateId: string) {
    const item = candidates.find((candidate) => candidate.id === candidateId);
    if (item) void save({ type: "draft", selection: { candidateId: item.id, version: item.version } });
  }

  if (decision?.status === "confirmed") {
    return (
      <div className="rounded-md border border-border bg-surface p-4">
        <p className="mb-1 text-sm text-muted-foreground">练习已确认</p>
        <PracticeDetails item={decision.choice} />
        {task ? <Link href={`/dashboard/tasks#task-${task.id}`} className="text-sm font-medium text-primary underline">打开任务 · {task.title}</Link>
          : <p className="text-sm text-muted-foreground">关联任务已不存在。</p>}
      </div>
    );
  }

  const confirmLabel = selected?.pendingTriage
    ? selected.taskId ? "确认分类并关联已有任务" : "确认分类并创建练习任务"
    : selected?.taskId ? "确认练习并关联已有任务" : "确认并创建练习任务";

  return (
    <div className="space-y-3">
      {decision?.status === "skipped" && <p role="status" className="text-sm text-muted-foreground">已跳过这一天的练习，可重新选择。</p>}
      {decision?.status === "draft" && <p role="status" className="text-sm text-muted-foreground">
        {selected ? `草稿已保存 · ${selected.title}` : `已保存的候选「${decision.choice.title}」当前不可用，请更换或跳过。`}
      </p>}
      {candidates.length === 0 && <p className="text-sm text-muted-foreground">工程池暂无符合条件的候选。可前往 <Link href="/inbox/pools" className="text-primary underline">候选池</Link> 查看分池依据。</p>}
      {cards.map((item) => (
        <div key={item.id} className={`rounded-md border bg-surface p-4 ${item.id === selected?.id ? "border-primary" : "border-border"}`}>
          <PracticeDetails item={item} taskId={item.taskId} />
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm">
          {selected ? "更换练习" : "选择练习"}
          <select
            className="ml-2 rounded-md border border-border bg-surface px-2 py-2"
            disabled={pending || candidates.length === 0}
            value={selected?.id ?? ""}
            onChange={(event) => choose(event.target.value)}
          >
            <option value="" disabled>选择工程候选</option>
            {candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.title}</option>)}
          </select>
        </label>
        {decision?.status !== "skipped" && <button type="button" className={button} disabled={pending} onClick={() => void save({ type: "skip" })}>跳过练习</button>}
        {selected && <button
          type="button"
          className={`${button} bg-primary text-primary-foreground`}
          disabled={pending}
          onClick={() => void save({ type: "confirm", selection: { candidateId: selected.id, version: selected.version } })}
        >{confirmLabel}</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
