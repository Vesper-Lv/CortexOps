import { afterEach, beforeEach, expect, it } from "vitest";
import { getCandidatePoolGroups } from "@/server/services/candidatePools";
import { prisma } from "@/server/db";
import { createSignalRepository } from "@/server/importers/prismaSignalRepository";
import { mapToCandidate } from "@/server/importers/recordMapper";

let runId: string;
let candidateIds: string[];
let setupPassed: boolean;
beforeEach(async () => {
  candidateIds = [];
  setupPassed = false;
  if (process.env.DATABASE_URL !== "file:/private/tmp/cortexops-dashboard-baseline.db") throw new Error("Isolated temporary database required");
  runId = (await prisma.importRun.create({ data: {} })).id;
  setupPassed = true;
});
afterEach(async () => {
  if (!setupPassed) return;
  await prisma.auditLog.deleteMany({ where: { entityType: "candidate", entityId: { in: candidateIds } } });
  await prisma.candidate.deleteMany({ where: { id: { in: candidateIds } } });
  await prisma.importRun.delete({ where: { id: runId } });
});

it("retains an audited manual candidate suggestion while reimporting updated source evidence", async () => {
  const value = { id: `reason-${runId}`, title: "Old source", reason: "Old AI reason", priority: "P2", human_status: "pending", final_pool: "knowledge_gap", aihot_summary: "Old source summary" };
  const input = mapToCandidate({ value, raw: JSON.stringify(value), line: 1 }, { poolName: "knowledge-gap", sourceFile: "test-candidate-reason.jsonl" });
  const candidate = await prisma.candidate.create({ data: { ...input, importRunId: runId, reason: "人工建议先做最小验证", priority: "P0", humanStatus: "confirmed" } });
  candidateIds.push(candidate.id);
  await prisma.auditLog.create({ data: { entityType: "candidate", entityId: candidate.id, action: "change_reason", fromValue: "Old AI reason", toValue: "人工建议先做最小验证" } });
  const next = { ...value, title: "New source", reason: "New AI reason", aihot_summary: "" };
  const nextInput = mapToCandidate({ value: next, raw: JSON.stringify(next), line: 1 }, { poolName: "knowledge-gap", sourceFile: "test-candidate-reason.jsonl" });
  await createSignalRepository(prisma).upsertCandidate({ ...nextInput, importRunId: runId });
  const refreshed = await prisma.candidate.findUniqueOrThrow({ where: { id: candidate.id } });
  expect(refreshed).toMatchObject({ reason: "人工建议先做最小验证", title: "New source", aihotSummary: "", priority: "P0", humanStatus: "confirmed" });
  expect(JSON.parse(refreshed.rawJson).reason).toBe("New AI reason");
  const groups = await getCandidatePoolGroups();
  expect(groups.flatMap((group) => group.items).find((row) => row.id === candidate.id))
    .toMatchObject({ summary: "", reason: "人工建议先做最小验证" });
});

it("refreshes an AI-owned candidate reason when no manual reason audit exists", async () => {
  const value = { id: `ai-reason-${runId}`, title: "Source", reason: "Old AI reason", priority: "P2", human_status: "pending" };
  const input = mapToCandidate({ value, raw: JSON.stringify(value), line: 1 }, { poolName: "knowledge-gap", sourceFile: "test-candidate-reason.jsonl" });
  const candidate = await prisma.candidate.create({ data: { ...input, importRunId: runId } });
  candidateIds.push(candidate.id);
  const next = { ...value, reason: "New AI reason" };
  const nextInput = mapToCandidate({ value: next, raw: JSON.stringify(next), line: 1 }, { poolName: "knowledge-gap", sourceFile: "test-candidate-reason.jsonl" });
  await createSignalRepository(prisma).upsertCandidate({ ...nextInput, importRunId: runId });
  expect(await prisma.candidate.findUnique({ where: { id: candidate.id } })).toMatchObject({ reason: "New AI reason", rawJson: JSON.stringify(next) });
});
