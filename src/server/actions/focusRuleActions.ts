"use server";

import { revalidatePath } from "next/cache";
import {
  exportFocusPolicyMarkdown,
  reloadFocusPolicyFromDisk,
  type SaveFocusRuleInput
} from "@/server/services/focusRules";
import {
  recordFocusRuleCreateOrUpdateWithUndo,
  recordFocusRuleStatusWithUndo,
  type UndoReceipt
} from "@/server/services/globalUndo";

export type FocusRuleActionResult = {
  ok: boolean;
  message: string;
  undo?: UndoReceipt | null;
};

export async function pauseFocusRuleAction(focusId: string): Promise<FocusRuleActionResult> {
  const undo = await recordFocusRuleStatusWithUndo(focusId, "pause");
  revalidatePath("/settings/focus-rules");
  return {
    ok: true,
    message: "规则已暂停，并已同步写回 docs/focus-policy.md（可按 ⌘Z 撤回）。",
    undo
  };
}

export async function activateFocusRuleAction(focusId: string): Promise<FocusRuleActionResult> {
  const undo = await recordFocusRuleStatusWithUndo(focusId, "activate");
  revalidatePath("/settings/focus-rules");
  return {
    ok: true,
    message: "规则已激活，并已同步写回 docs/focus-policy.md（可按 ⌘Z 撤回）。",
    undo
  };
}

export async function archiveFocusRuleAction(focusId: string): Promise<FocusRuleActionResult> {
  const undo = await recordFocusRuleStatusWithUndo(focusId, "archive");
  revalidatePath("/settings/focus-rules");
  return {
    ok: true,
    message: "规则已归档，并已同步写回 docs/focus-policy.md（可按 ⌘Z 撤回）。",
    undo
  };
}

export async function extendFocusRuleAction(
  focusId: string,
  newEndDate: string
): Promise<FocusRuleActionResult> {
  const undo = await recordFocusRuleStatusWithUndo(focusId, "extend", newEndDate);
  revalidatePath("/settings/focus-rules");
  return {
    ok: true,
    message: `过期日期已更新为 ${newEndDate}，并已同步写回 docs/focus-policy.md（可按 ⌘Z 撤回）。`,
    undo
  };
}

export async function saveFocusRuleAction(
  input: SaveFocusRuleInput
): Promise<FocusRuleActionResult> {
  try {
    const undo = await recordFocusRuleCreateOrUpdateWithUndo(input);
    revalidatePath("/settings/focus-rules");
    return {
      ok: true,
      message: `已保存规则「${input.name}」，并已同步写回 docs/focus-policy.md（可按 ⌘Z 撤回）。`,
      undo
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "保存失败" };
  }
}

export async function reloadFocusPolicyAction(): Promise<FocusRuleActionResult> {
  try {
    const res = await reloadFocusPolicyFromDisk();
    revalidatePath("/settings/focus-rules");
    return { ok: true, message: `已从 docs/focus-policy.md 同步 ${res.imported} 条规则。` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "重新加载失败" };
  }
}

export async function exportFocusPolicyAction(): Promise<string> {
  return exportFocusPolicyMarkdown();
}
