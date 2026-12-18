export type UndoPushedEvent = {
  undoId: string;
  label: string;
  scope?: string;
};

export type UndoCompletedEvent = {
  undoneId?: string;
  label?: string;
  scope?: string;
};

export const UNDO_PUSHED_EVENT = "cortexops:undo-pushed";
export const UNDO_COMPLETED_EVENT = "cortexops:undo-completed";

export function notifyUndoPushed(receipt: UndoPushedEvent | null | undefined): void {
  if (!receipt || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<UndoPushedEvent>(UNDO_PUSHED_EVENT, { detail: receipt }));
}

export function notifyUndoCompleted(detail: UndoCompletedEvent): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<UndoCompletedEvent>(UNDO_COMPLETED_EVENT, { detail }));
}
