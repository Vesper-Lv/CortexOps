"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw, X } from "lucide-react";
import { undoLatestGlobalAction } from "@/server/actions/undoActions";
import {
  notifyUndoCompleted,
  UNDO_PUSHED_EVENT,
  type UndoPushedEvent
} from "@/shared/undoBus";

type ToastState =
  | { kind: "action"; undoId: string; label: string }
  | { kind: "feedback"; message: string; isError?: boolean };

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

export function GlobalUndoProvider() {
  const router = useRouter();
  const [toast, setToast] = useState<ToastState | null>(null);
  const [undoing, setUndoing] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoingRef = useRef(false);

  const scheduleHide = useCallback((ms: number) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setToast(null);
    }, ms);
  }, []);

  const triggerUndo = useCallback(
    async (expectedId?: string) => {
      if (undoingRef.current) return;
      undoingRef.current = true;
      setUndoing(true);
      try {
        const res = await undoLatestGlobalAction(expectedId);
        if (res.ok) {
          notifyUndoCompleted({
            undoneId: res.undoneId,
            label: res.label,
            scope: res.scope
          });
          setToast({
            kind: "feedback",
            message: res.remainingCount > 0 ? `${res.message}（还可继续 ⌘Z 撤回 ${res.remainingCount} 步）` : res.message
          });
          scheduleHide(4000);
          router.refresh();
        } else {
          setToast({ kind: "feedback", message: res.message, isError: false });
          scheduleHide(2500);
        }
      } catch {
        setToast({ kind: "feedback", message: "撤回失败，请稍后重试。", isError: true });
        scheduleHide(3000);
      } finally {
        undoingRef.current = false;
        setUndoing(false);
      }
    },
    [router, scheduleHide]
  );

  useEffect(() => {
    const onUndoPushed = (ev: Event) => {
      const custom = ev as CustomEvent<UndoPushedEvent>;
      if (!custom.detail?.undoId) return;
      setToast({
        kind: "action",
        undoId: custom.detail.undoId,
        label: custom.detail.label
      });
      scheduleHide(6000);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "z") return;
      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return;
      e.preventDefault();
      void triggerUndo();
    };

    window.addEventListener(UNDO_PUSHED_EVENT, onUndoPushed);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(UNDO_PUSHED_EVENT, onUndoPushed);
      window.removeEventListener("keydown", onKeyDown);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [scheduleHide, triggerUndo]);

  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full border border-border bg-foreground px-4 py-2 text-xs text-background shadow-lg"
    >
      {toast.kind === "action" ? (
        <>
          <span className="max-w-[260px] truncate font-medium">{toast.label}</span>
          <button
            type="button"
            disabled={undoing}
            onClick={() => void triggerUndo(toast.undoId)}
            className="inline-flex items-center gap-1 rounded-full bg-background/15 px-2.5 py-1 font-medium text-background transition hover:bg-background/25 disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" />
            撤回 ⌘Z
          </button>
        </>
      ) : (
        <span className={toast.isError ? "font-medium text-rose-300" : "font-medium"}>
          {toast.message}
        </span>
      )}
      <button
        type="button"
        onClick={() => setToast(null)}
        aria-label="关闭提示"
        className="rounded-full p-0.5 text-background/70 hover:text-background"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
