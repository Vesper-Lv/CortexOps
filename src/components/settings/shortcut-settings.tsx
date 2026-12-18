"use client";

import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  formatShortcutKey,
  resetShortcuts,
  saveShortcut,
  SHORTCUT_LABELS,
  useShortcuts,
  type ShortcutAction
} from "@/shared/shortcuts";

const ACTIONS = Object.keys(SHORTCUT_LABELS) as ShortcutAction[];

export function ShortcutSettings() {
  const shortcuts = useShortcuts();
  const [recording, setRecording] = useState<ShortcutAction | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        return;
      }
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      saveShortcut(recording, event.key);
      setRecording(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recording]);

  return (
    <div className="rounded-xl border border-border bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-foreground">分拣快捷键</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            在 Today 页面生效（输入框或搜索框打开时自动暂停）。点击右侧按键后按下新键即可自定义；撤回固定为 ⌘Z / Ctrl+Z，全局搜索固定为 ⌘K / Ctrl+K。
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setRecording(null);
            resetShortcuts();
          }}
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          恢复默认
        </button>
      </div>

      <ul className="mt-4 divide-y divide-border">
        {ACTIONS.map((action) => {
          const meta = SHORTCUT_LABELS[action];
          const isRecording = recording === action;
          return (
            <li key={action} className="flex items-center justify-between py-2.5 text-sm">
              <div className="flex items-center gap-2">
                <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  {meta.group}
                </span>
                <span className="text-foreground">{meta.label}</span>
              </div>
              <button
                type="button"
                onClick={() => setRecording(isRecording ? null : action)}
                className={`min-w-20 rounded-md border px-3 py-1 text-center font-mono text-xs transition ${
                  isRecording
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-background text-foreground hover:border-foreground/40"
                }`}
              >
                {isRecording ? "请按键…" : formatShortcutKey(shortcuts[action])}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
