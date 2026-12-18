"use server";

import { revalidatePath } from "next/cache";
import {
  activateFocusRule,
  archiveFocusRule,
  extendFocusRule,
  exportFocusPolicyMarkdown,
  pauseFocusRule,
  reloadFocusPolicyFromDisk,
  saveFocusRule,
  syncFocusPolicyToDisk,
  type SaveFocusRuleInput
} from "@/server/services/focusRules";

export type FocusRuleActionResult = {
  ok: boolean;
  message: string;
};

async function syncAndRevalidate(actionLabel: string): Promise<FocusRuleActionResult> {
  try {
    const sync = await syncFocusPolicyToDisk();
    revalidatePath("/settings/focus-rules");
    return {
      ok: true,
      message: `${actionLabel}，并已同步写回 docs/focus-policy.md（更新 ${sync.updated} / 新增 ${sync.appended}）。`
    };
  } catch (error) {
    revalidatePath("/settings/focus-rules");
    return {
      ok: true,
      message: `${actionLabel}（数据库已保存，但回写文件失败：${error instanceof Error ? error.message : "unknown"}）`
    };
  }
}

export async function pauseFocusRuleAction(focusId: string): Promise<FocusRuleActionResult> {
  await pauseFocusRule(focusId);
  return syncAndRevalidate("规则已暂停");
}

export async function activateFocusRuleAction(focusId: string): Promise<FocusRuleActionResult> {
  await activateFocusRule(focusId);
  return syncAndRevalidate("规则已激活");
}

export async function archiveFocusRuleAction(focusId: string): Promise<FocusRuleActionResult> {
  await archiveFocusRule(focusId);
  return syncAndRevalidate("规则已归档");
}

export async function extendFocusRuleAction(
  focusId: string,
  newEndDate: string
): Promise<FocusRuleActionResult> {
  await extendFocusRule(focusId, newEndDate);
  return syncAndRevalidate(`过期日期已更新为 ${newEndDate}`);
}

export async function saveFocusRuleAction(
  input: SaveFocusRuleInput
): Promise<FocusRuleActionResult> {
  try {
    await saveFocusRule(input);
    return syncAndRevalidate(`已保存规则「${input.name}」`);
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
