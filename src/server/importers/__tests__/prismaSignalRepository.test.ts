import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CandidateInput, SignalInput } from "@/server/importers/recordMapper";

const { signalCreate, signalFindUnique, signalUpdateMany, auditFindFirst, candidateUpsert, candidateFindUnique, candidateUpdateMany, importRunCreate, importRunUpdate } = vi.hoisted(() => ({
  signalCreate: vi.fn(),
  signalFindUnique: vi.fn(),
  signalUpdateMany: vi.fn(),
  auditFindFirst: vi.fn(),
  candidateUpsert: vi.fn(),
  candidateFindUnique: vi.fn(),
  candidateUpdateMany: vi.fn(),
  importRunCreate: vi.fn(),
  importRunUpdate: vi.fn()
}));

vi.mock("@/server/db", () => ({
  prisma: {
    importRun: {
      create: importRunCreate,
      update: importRunUpdate
    },
    signal: { create: signalCreate, findUnique: signalFindUnique, updateMany: signalUpdateMany },
    auditLog: { findFirst: auditFindFirst },
    candidate: { upsert: candidateUpsert, findUnique: candidateFindUnique, updateMany: candidateUpdateMany }
  }
}));

import { prismaSignalRepository } from "@/server/importers/prismaSignalRepository";

function baseSignal(overrides: Partial<SignalInput & { importRunId: string }> = {}): SignalInput & {
  importRunId: string;
} {
  return {
    recordKey: "daily:test-1",
    stream: "daily",
    externalId: "test-1",
    canonicalKey: null,
    date: "2026-07-02",
    title: "Original title",
    sourceName: null,
    sourceUrl: "https://example.com",
    originalUrl: null,
    priority: "P1",
    suggestedPool: "knowledge_gap",
    finalPool: "knowledge_gap",
    humanStatus: "pending",
    status: null,
    readingPackStatus: "candidate",
    duplicateStatus: null,
    practiceFit: null,
    category: null,
    publishedAt: null,
    reason: null,
    aihotSummary: null,
    codexSummary: null,
    rawJson: "{}",
    sourceFile: "state/daily/2026-07-02-links.jsonl",
    sourceLine: 1,
    importRunId: "run1",
    ...overrides
  };
}

function baseCandidate(overrides: Partial<CandidateInput & { importRunId: string }> = {}): CandidateInput & {
  importRunId: string;
} {
  return {
    recordKey: "product-inspiration:test-1",
    poolName: "product-inspiration",
    externalId: "test-1",
    canonicalKey: null,
    date: null,
    title: "Pool item",
    sourceName: null,
    sourceUrl: "https://example.com",
    originalUrl: null,
    priority: "P2",
    suggestedPool: "product_inspiration",
    finalPool: "product_inspiration",
    humanStatus: "pending",
    status: null,
    readingPackStatus: null,
    duplicateStatus: null,
    practiceFit: null,
    category: null,
    publishedAt: null,
    reason: null,
    aihotSummary: null,
    codexSummary: null,
    rawJson: "{}",
    sourceFile: "pools/product-inspiration.jsonl",
    sourceLine: 1,
    importRunId: "run1",
    ...overrides
  };
}

describe("prismaSignalRepository", () => {
  beforeEach(() => {
    signalCreate.mockReset().mockResolvedValue({});
    signalFindUnique.mockReset().mockResolvedValue(null);
    signalUpdateMany.mockReset().mockResolvedValue({ count: 1 });
    auditFindFirst.mockReset().mockResolvedValue(null);
    candidateUpsert.mockReset().mockResolvedValue({});
    candidateFindUnique.mockReset().mockResolvedValue(null);
    candidateUpdateMany.mockReset().mockResolvedValue({ count: 1 });
    importRunCreate.mockReset().mockResolvedValue({ id: "run1" });
    importRunUpdate.mockReset().mockResolvedValue({});
  });

  it("seeds human-owned fields on signal create", async () => {
    await prismaSignalRepository.upsertSignal(
      baseSignal({
        humanStatus: "confirmed",
        finalPool: "demo_replication",
        readingPackStatus: "selected",
        status: "watching"
      })
    );

    const call = signalCreate.mock.calls[0][0];
    expect(call.data.humanStatus).toBe("confirmed");
    expect(call.data.finalPool).toBe("demo_replication");
    expect(call.data.readingPackStatus).toBe("selected");
    expect(call.data.status).toBe("watching");
  });

  it("omits human-owned fields from signal update while refreshing content", async () => {
    signalFindUnique.mockResolvedValue({ ...baseSignal(), id: "existing", updatedAt: new Date(), humanStatus: "confirmed" });
    await prismaSignalRepository.upsertSignal(
      baseSignal({
        title: "Updated title",
        humanStatus: "confirmed",
        finalPool: "demo_replication",
        readingPackStatus: "selected",
        status: "watching"
      })
    );

    const call = signalUpdateMany.mock.calls[0][0];
    expect(call.data).toEqual(
      expect.not.objectContaining({
        humanStatus: expect.anything(),
        finalPool: expect.anything(),
        readingPackStatus: expect.anything(),
        status: expect.anything()
      })
    );
    expect(call.data.title).toBe("Updated title");
    expect(call.data).not.toHaveProperty("priority");
  });

  it("atomically refreshes untouched AI fields and their new raw evidence", async () => {
    const oldRaw = JSON.stringify({ priority: "P1", final_pool: "knowledge_gap", reading_pack_status: "candidate" });
    const updatedAt = new Date("2026-12-17T01:00:00Z");
    signalFindUnique.mockResolvedValue({ ...baseSignal({ rawJson: oldRaw }), id: "existing", updatedAt });
    const next = baseSignal({ priority: "P0", finalPool: "demo_replication", readingPackStatus: "selected", rawJson: "{\"revision\":2}" });
    await prismaSignalRepository.upsertSignal(next);
    expect(signalUpdateMany).toHaveBeenCalledWith({
      where: { id: "existing", updatedAt, rawJson: oldRaw },
      data: expect.objectContaining({ priority: "P0", finalPool: "demo_replication", readingPackStatus: "selected", rawJson: next.rawJson })
    });
    expect(signalCreate).not.toHaveBeenCalled();
  });

  it("preserves a concurrent human draft when the optimistic AI update loses its race", async () => {
    const oldRaw = JSON.stringify({ priority: "P1", final_pool: "knowledge_gap", reading_pack_status: "candidate" });
    const previous = { ...baseSignal({ rawJson: oldRaw }), id: "existing", updatedAt: new Date() };
    signalFindUnique.mockResolvedValueOnce(previous)
      .mockResolvedValueOnce({ ...previous, readingPackStatus: "selected" });
    signalUpdateMany.mockResolvedValueOnce({ count: 0 });
    await prismaSignalRepository.upsertSignal(baseSignal({ priority: "P0", readingPackStatus: "selected", rawJson: "{\"revision\":2}" }));
    const update = signalUpdateMany.mock.calls[1][0].data;
    expect(update).not.toHaveProperty("priority");
    expect(update).not.toHaveProperty("readingPackStatus");
    expect(update).not.toHaveProperty("finalPool");
    expect(update.rawJson).toBe("{\"revision\":2}");
  });

  it("fails after bounded contention without publishing a partial signal update", async () => {
    signalFindUnique.mockResolvedValue({ ...baseSignal(), id: "existing", updatedAt: new Date() });
    signalUpdateMany.mockResolvedValue({ count: 0 });
    await expect(prismaSignalRepository.upsertSignal(baseSignal())).rejects.toThrow(/Signal changed during import/);
    expect(signalFindUnique).toHaveBeenCalledTimes(5);
    expect(signalUpdateMany).toHaveBeenCalledTimes(5);
    expect(signalCreate).not.toHaveBeenCalled();
  });

  it("keeps fields human-owned after an audit even when they equal the old AI values", async () => {
    const oldRaw = JSON.stringify({ priority: "P1", final_pool: "knowledge_gap", reading_pack_status: "candidate" });
    signalFindUnique.mockResolvedValue({ ...baseSignal({ rawJson: oldRaw }), id: "existing", updatedAt: new Date() });
    auditFindFirst.mockResolvedValue({ id: "human-draft" });
    await prismaSignalRepository.upsertSignal(baseSignal({ priority: "P0", readingPackStatus: "selected", rawJson: "{\"revision\":2}" }));
    expect(signalUpdateMany.mock.calls[0][0].data).not.toHaveProperty("readingPackStatus");
  });

  it("preserves an audited manual candidate reason while source content refreshes", async () => {
    candidateFindUnique.mockResolvedValue({ id: "candidate", updatedAt: new Date() });
    auditFindFirst.mockResolvedValue({ id: "reason-edit" });
    await prismaSignalRepository.upsertCandidate(baseCandidate({ title: "New source title", reason: "New AI reason" }));
    expect(candidateUpsert.mock.calls[0][0].update).not.toHaveProperty("reason");
    expect(candidateUpsert.mock.calls[0][0].update.title).toBe("New source title");
  });

  it("refreshes untouched AI candidate reasons with an optimistic content update", async () => {
    const updatedAt = new Date("2026-12-17T01:00:00Z");
    candidateFindUnique.mockResolvedValue({ id: "candidate", updatedAt });
    await prismaSignalRepository.upsertCandidate(baseCandidate({ reason: "New AI reason" }));
    expect(candidateUpdateMany).toHaveBeenCalledWith({
      where: { id: "candidate", updatedAt },
      data: expect.objectContaining({ reason: "New AI reason" })
    });
    expect(candidateUpsert).not.toHaveBeenCalled();
  });

  it("preserves a concurrent reason edit when an optimistic candidate update loses its race", async () => {
    candidateFindUnique.mockResolvedValue({ id: "candidate", updatedAt: new Date() });
    candidateUpdateMany.mockResolvedValue({ count: 0 });
    await prismaSignalRepository.upsertCandidate(baseCandidate({ reason: "New AI reason" }));
    expect(candidateUpsert.mock.calls[0][0].update).not.toHaveProperty("reason");
  });

  it("seeds human-owned fields on candidate create", async () => {
    await prismaSignalRepository.upsertCandidate(
      baseCandidate({
        humanStatus: "changed",
        finalPool: "archive",
        readingPackStatus: "not_selected",
        status: "confirmed"
      })
    );

    const call = candidateUpsert.mock.calls[0][0];
    expect(call.create.humanStatus).toBe("changed");
    expect(call.create.finalPool).toBe("archive");
    expect(call.create.readingPackStatus).toBe("not_selected");
    expect(call.create.status).toBe("confirmed");
  });

  it("omits human-owned fields from candidate update while refreshing content", async () => {
    await prismaSignalRepository.upsertCandidate(
      baseCandidate({
        title: "Updated pool title",
        humanStatus: "changed",
        finalPool: "archive",
        readingPackStatus: "not_selected",
        status: "confirmed"
      })
    );

    const call = candidateUpsert.mock.calls[0][0];
    expect(call.update).toEqual(
      expect.not.objectContaining({
        humanStatus: expect.anything(),
        finalPool: expect.anything(),
        readingPackStatus: expect.anything(),
        status: expect.anything()
      })
    );
    expect(call.update.title).toBe("Updated pool title");
    expect(call.update).not.toHaveProperty("priority");
  });
});
