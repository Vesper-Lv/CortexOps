import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { exportFocusPolicyToMarkdown } from "@/server/exporters/focusPolicyExporter";
import { resolveCortexDataRoot } from "@/server/services/globalSearch";
import {
  extractFocusRulesFromMarkdown,
  serializeFocusRuleToYaml,
  type ParsedFocusRule
} from "@/server/importers/focusPolicyParser";
import type { FocusRuleItem } from "@/shared/focusRules";
import {
  assertValidFocusRuleStatus,
  assertValidIsoDate,
  buildImpactPreview,
  isFocusRuleEffective,
  parseJsonArray
} from "@/shared/focusRules";

function mapRule(row: {
  id: string;
  focusId: string;
  name: string;
  description: string;
  status: string;
  priorityBoost: string;
  sourceTypesJson: string;
  contentTagsJson: string;
  candidatePoolBoostJson: string;
  appliesToJson: string;
  startDate: string;
  endDate: string | null;
  reviewCadence: string | null;
  notes: string | null;
}): FocusRuleItem {
  const sourceTypes = parseJsonArray(row.sourceTypesJson);
  const contentTags = parseJsonArray(row.contentTagsJson);
  const candidatePoolBoost = parseJsonArray(row.candidatePoolBoostJson);
  const appliesTo = parseJsonArray(row.appliesToJson);

  return {
    id: row.id,
    focusId: row.focusId,
    name: row.name,
    description: row.description,
    status: row.status,
    priorityBoost: row.priorityBoost,
    sourceTypes,
    contentTags,
    candidatePoolBoost,
    appliesTo,
    startDate: row.startDate,
    endDate: row.endDate,
    reviewCadence: row.reviewCadence,
    notes: row.notes,
    isEffective: isFocusRuleEffective(row)
  };
}

function toDbInput(rule: ParsedFocusRule) {
  return {
    focusId: rule.focus_id,
    name: rule.name,
    description: rule.description,
    status: rule.status,
    priorityBoost: rule.priority_boost,
    sourceTypesJson: JSON.stringify(rule.source_types),
    contentTagsJson: JSON.stringify(rule.content_tags),
    candidatePoolBoostJson: JSON.stringify(rule.candidate_pool_boost),
    appliesToJson: JSON.stringify(rule.applies_to),
    startDate: rule.start_date,
    endDate: rule.end_date ?? null,
    reviewCadence: rule.review_cadence ?? null,
    notes: rule.notes ?? null
  };
}

export async function importFocusPolicyFromMarkdown(
  markdown: string,
  options?: { preserveUserEdits?: boolean }
): Promise<{ imported: number; skipped: number }> {
  const parsed = extractFocusRulesFromMarkdown(markdown);
  let imported = 0;
  let skipped = 0;

  for (const rule of parsed) {
    const existing = await prisma.focusRule.findUnique({ where: { focusId: rule.focus_id } });
    if (existing && options?.preserveUserEdits) {
      skipped += 1;
      continue;
    }

    await prisma.focusRule.upsert({
      where: { focusId: rule.focus_id },
      create: toDbInput(rule),
      update: toDbInput(rule)
    });
    imported += 1;
  }

  return { imported, skipped };
}

export async function listFocusRules(status?: string): Promise<FocusRuleItem[]> {
  const rows = await prisma.focusRule.findMany({
    where: status ? { status } : undefined,
    orderBy: [{ status: "asc" }, { startDate: "desc" }]
  });
  return rows.map(mapRule);
}

export async function getFocusRuleImpactPreview(focusId: string): Promise<string[]> {
  const row = await prisma.focusRule.findUnique({ where: { focusId } });
  if (!row) return [];
  return buildImpactPreview({
    name: row.name,
    sourceTypes: parseJsonArray(row.sourceTypesJson),
    candidatePoolBoost: parseJsonArray(row.candidatePoolBoostJson),
    appliesTo: parseJsonArray(row.appliesToJson),
    priorityBoost: row.priorityBoost
  });
}

export async function pauseFocusRule(focusId: string): Promise<void> {
  await updateFocusRuleStatus(focusId, "paused");
}

export async function activateFocusRule(focusId: string): Promise<void> {
  await updateFocusRuleStatus(focusId, "active");
}

export async function archiveFocusRule(focusId: string): Promise<void> {
  await updateFocusRuleStatus(focusId, "archived");
}

export async function extendFocusRule(focusId: string, newEndDate: string): Promise<void> {
  assertValidIsoDate(newEndDate);
  const rule = await prisma.focusRule.findUnique({ where: { focusId } });
  if (!rule) throw new Error("focus rule not found");

  await prisma.$transaction([
    prisma.focusRule.update({
      where: { focusId },
      data: { endDate: newEndDate, status: rule.status === "expired" ? "active" : rule.status }
    }),
    prisma.auditLog.create({
      data: {
        entityType: "focus_rule",
        entityId: rule.id,
        action: "extend",
        fromValue: rule.endDate,
        toValue: newEndDate
      }
    })
  ]);
}

async function updateFocusRuleStatus(focusId: string, status: string): Promise<void> {
  assertValidFocusRuleStatus(status);
  const rule = await prisma.focusRule.findUnique({ where: { focusId } });
  if (!rule) throw new Error("focus rule not found");

  await prisma.$transaction([
    prisma.focusRule.update({ where: { focusId }, data: { status } }),
    prisma.auditLog.create({
      data: {
        entityType: "focus_rule",
        entityId: rule.id,
        action: "update_status",
        fromValue: rule.status,
        toValue: status
      }
    })
  ]);
}

export async function refreshExpiredFocusRules(): Promise<number> {
  const today = new Date().toISOString().slice(0, 10);
  const result = await prisma.focusRule.updateMany({
    where: {
      status: "active",
      endDate: { lt: today }
    },
    data: { status: "expired" }
  });
  return result.count;
}

export async function listEffectiveFocusRules(): Promise<FocusRuleItem[]> {
  await refreshExpiredFocusRules();
  const rows = await prisma.focusRule.findMany({ where: { status: "active" } });
  return rows.map(mapRule).filter((r) => r.isEffective);
}

export async function exportFocusPolicyMarkdown(): Promise<string> {
  const rules = await prisma.focusRule.findMany({ orderBy: { focusId: "asc" } });
  const header = `# CortexOps Focus Policy (exported)

Generated from workbench FocusRule table. Edit in UI or sync back to docs/focus-policy.md.

`;
  const body = rules
    .map((r) => {
      const parsed: ParsedFocusRule = {
        focus_id: r.focusId,
        name: r.name,
        description: r.description,
        status: r.status,
        priority_boost: r.priorityBoost,
        source_types: parseJsonArray(r.sourceTypesJson),
        content_tags: parseJsonArray(r.contentTagsJson),
        candidate_pool_boost: parseJsonArray(r.candidatePoolBoostJson),
        applies_to: parseJsonArray(r.appliesToJson),
        start_date: r.startDate,
        end_date: r.endDate ?? undefined,
        review_cadence: r.reviewCadence ?? undefined,
        notes: r.notes ?? undefined
      };
      return `### ${r.name}\n\n\`\`\`yaml\n${serializeFocusRuleToYaml(parsed)}\n\`\`\``;
    })
    .join("\n\n");

  return header + body;
}

export type SaveFocusRuleInput = {
  focusId: string;
  name: string;
  description: string;
  status: string;
  priorityBoost: string;
  sourceTypes: string[];
  contentTags: string[];
  candidatePoolBoost: string[];
  appliesTo: string[];
  startDate: string;
  endDate: string | null;
  reviewCadence?: string | null;
  notes?: string | null;
};

export async function saveFocusRule(input: SaveFocusRuleInput): Promise<void> {
  const focusId = input.focusId.trim();
  if (!focusId) throw new Error("focus_id 不能为空");
  if (!input.name.trim()) throw new Error("规则名称不能为空");
  assertValidFocusRuleStatus(input.status);
  assertValidIsoDate(input.startDate);
  if (input.endDate) assertValidIsoDate(input.endDate);

  const existing = await prisma.focusRule.findUnique({ where: { focusId } });
  const data = {
    focusId,
    name: input.name.trim(),
    description: input.description.trim(),
    status: input.status,
    priorityBoost: input.priorityBoost || "medium",
    sourceTypesJson: JSON.stringify(input.sourceTypes.map((s) => s.trim()).filter(Boolean)),
    contentTagsJson: JSON.stringify(input.contentTags.map((s) => s.trim()).filter(Boolean)),
    candidatePoolBoostJson: JSON.stringify(input.candidatePoolBoost.map((s) => s.trim()).filter(Boolean)),
    appliesToJson: JSON.stringify(input.appliesTo.map((s) => s.trim()).filter(Boolean)),
    startDate: input.startDate,
    endDate: input.endDate || null,
    reviewCadence: input.reviewCadence?.trim() || null,
    notes: input.notes?.trim() || null
  };

  const saved = await prisma.focusRule.upsert({
    where: { focusId },
    create: data,
    update: data
  });

  await prisma.auditLog.create({
    data: {
      entityType: "focus_rule",
      entityId: saved.id,
      action: existing ? "edit" : "create",
      fromValue: existing ? JSON.stringify({ name: existing.name, status: existing.status, endDate: existing.endDate }) : null,
      toValue: JSON.stringify({ name: saved.name, status: saved.status, endDate: saved.endDate })
    }
  });
}

async function atomicWriteText(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, filePath);
}

export async function syncFocusPolicyToDisk(
  dataRoot?: string
): Promise<{ path: string; updated: number; appended: number }> {
  const root = dataRoot ?? (await resolveCortexDataRoot());
  const filePath = path.join(root, "docs/focus-policy.md");
  let existing = "";
  try {
    existing = await readFile(filePath, "utf8");
  } catch {
    existing = "# CortexOps Focus Policy\n\n";
  }

  const res = await exportFocusPolicyToMarkdown(existing, {
    dryRun: false,
    writeFile: (content) => atomicWriteText(filePath, content)
  });

  return { path: filePath, updated: res.updated, appended: res.appended };
}

export async function reloadFocusPolicyFromDisk(
  dataRoot?: string
): Promise<{ path: string; imported: number; skipped: number }> {
  const root = dataRoot ?? (await resolveCortexDataRoot());
  const filePath = path.join(root, "docs/focus-policy.md");
  let markdown = "";
  try {
    markdown = await readFile(filePath, "utf8");
  } catch {
    return { path: filePath, imported: 0, skipped: 0 };
  }
  const result = await importFocusPolicyFromMarkdown(markdown);
  return { path: filePath, ...result };
}
