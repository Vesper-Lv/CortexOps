"use client";

import { useMemo, useSyncExternalStore } from "react";

export type ShortcutAction =
  | "prevCard"
  | "nextCard"
  | "openLink"
  | "assignProduct"
  | "assignEngineering"
  | "assignPaper"
  | "like"
  | "dislike";

export type ShortcutMap = Record<ShortcutAction, string>;

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  prevCard: "ArrowUp",
  nextCard: "ArrowDown",
  openLink: "Enter",
  assignProduct: "1",
  assignEngineering: "2",
  assignPaper: "3",
  like: "s",
  dislike: "x"
};

export const SHORTCUT_LABELS: Record<ShortcutAction, { label: string; group: "导航" | "分拣" }> = {
  prevCard: { label: "上一张卡片", group: "导航" },
  nextCard: { label: "下一张卡片", group: "导航" },
  openLink: { label: "新标签页打开原文", group: "导航" },
  assignProduct: { label: "一键入产品池", group: "分拣" },
  assignEngineering: { label: "一键入工程池", group: "分拣" },
  assignPaper: { label: "一键入论文池", group: "分拣" },
  like: { label: "显式点赞", group: "分拣" },
  dislike: { label: "踩 / 跳过（打开原因）", group: "分拣" }
};

const STORAGE_KEY = "cortexops:shortcuts:v1";
const CHANGE_EVENT = "cortexops:shortcuts-change";

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(CHANGE_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(CHANGE_EVENT, cb);
  };
}

function getSnapshot(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "{}";
  } catch {
    return "{}";
  }
}

function getServerSnapshot(): string {
  return "{}";
}

export function useShortcuts(): ShortcutMap {
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return useMemo(() => {
    try {
      const parsed = JSON.parse(raw) as Partial<ShortcutMap>;
      return { ...DEFAULT_SHORTCUTS, ...parsed };
    } catch {
      return DEFAULT_SHORTCUTS;
    }
  }, [raw]);
}

export function saveShortcut(action: ShortcutAction, key: string): void {
  const normalized = key.length === 1 ? key.toLowerCase() : key;
  try {
    const current = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<ShortcutMap>;
    const next = { ...DEFAULT_SHORTCUTS, ...current, [action]: normalized };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // ignore storage failures
  }
}

export function resetShortcuts(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // ignore storage failures
  }
}

export function formatShortcutKey(key: string): string {
  switch (key) {
    case "ArrowUp":
      return "↑";
    case "ArrowDown":
      return "↓";
    case "ArrowLeft":
      return "←";
    case "ArrowRight":
      return "→";
    case "Enter":
      return "Enter";
    case " ":
      return "Space";
    default:
      return key.length === 1 ? key.toUpperCase() : key;
  }
}
