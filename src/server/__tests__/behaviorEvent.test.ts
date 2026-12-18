import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  computeWeightDeltas,
  quickTriageSignal,
  undoBehaviorEvent
} from "@/server/services/behaviorEvent";

describe("behaviorEvent three-tier weights and atomic SQLite Undo", () => {
  let runId = "";
  const createdSignalIds: string[] = [];
  const createdEventIds: string[] = [];

  beforeEach(async () => {
    if (process.env.DATABASE_URL !== "file:/private/tmp/cortexops-dashboard-baseline.db") {
      throw new Error("Isolated temporary database required");
    }
    const run = await prisma.importRun.create({ data: {} });
    runId = run.id;
  });

  afterEach(async () => {
    if (createdEventIds.length > 0) {
      await prisma.behaviorEvent.deleteMany({ where: { id: { in: createdEventIds } } });
      createdEventIds.length = 0;
    }
    if (createdSignalIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { entityId: { in: createdSignalIds } } });
      await prisma.candidate.deleteMany({ where: { importRunId: runId } });
      await prisma.signal.deleteMany({ where: { id: { in: createdSignalIds } } });
      createdSignalIds.length = 0;
    }
    await prisma.preferenceWeight.deleteMany({
      where: { key: { in: ["business model", "GTM", "security", "TestSourceX", "TestSourceLow"] } }
    });
    if (runId) {
      await prisma.importRun.deleteMany({ where: { id: runId } });
    }
  });

  async function makeSignal(overrides: Partial<{
    priority: string;
    suggestedPool: string;
    sourceName: string;
    tags: string[];
  }> = {}) {
    const tags = overrides.tags ?? ["business model", "GTM"];
    const sourceName = overrides.sourceName ?? "TestSourceX";
    const raw = {
      id: `${runId}-sig-${createdSignalIds.length}`,
      date: "2026-12-18",
      title: "Test Signal",
      priority: overrides.priority ?? "P1",
      suggested_pool: overrides.suggestedPool ?? "product",
      final_pool: overrides.suggestedPool ?? "product",
      human_status: "pending",
      reading_pack_status: "selected",
      content_tags: tags,
      source_name: sourceName
    };
    const sig = await prisma.signal.create({
      data: {
        recordKey: `test:be:${runId}:${createdSignalIds.length}`,
        stream: "daily",
        date: "2026-12-18",
        title: raw.title,
        sourceName,
        priority: raw.priority,
        suggestedPool: raw.suggested_pool,
        finalPool: raw.final_pool,
        humanStatus: "pending",
        status: "inbox",
        readingPackStatus: "selected",
        rawJson: JSON.stringify(raw),
        sourceFile: "test.jsonl",
        sourceLine: 1,
        importRunId: runId
      }
    });
    createdSignalIds.push(sig.id);
    return sig;
  }

  it("computes exact three-tier positive and layered negative weight deltas", () => {
    const strong = computeWeightDeltas("strong_positive", null, ["business model", "GTM"], "TestSourceX");
    expect(strong).toEqual([
      { dimension: "tag", key: "business model", delta: 1.0 },
      { dimension: "tag", key: "GTM", delta: 1.0 },
      { dimension: "source", key: "TestSourceX", delta: 0.5 }
    ]);

    const explicit = computeWeightDeltas("explicit_positive", null, ["business model"], "TestSourceX");
    expect(explicit).toEqual([
      { dimension: "tag", key: "business model", delta: 0.5 },
      { dimension: "source", key: "TestSourceX", delta: 0.3 }
    ]);

    const notInterested = computeWeightDeltas("negative", "topic_not_interested", ["security"], "TestSourceX");
    expect(notInterested).toEqual([
      { dimension: "tag", key: "security", delta: -1.0 },
      { dimension: "source", key: "TestSourceX", delta: -0.2 }
    ]);

    const tooShallow = computeWeightDeltas("negative", "too_shallow", ["security"], "TestSourceX");
    expect(tooShallow).toEqual([
      { dimension: "tag", key: "security", delta: -0.3 },
      { dimension: "source", key: "TestSourceX", delta: -0.5 }
    ]);

    const lowQuality = computeWeightDeltas("negative", "low_source_quality", ["security"], "TestSourceLow");
    expect(lowQuality).toEqual([
      { dimension: "source", key: "TestSourceLow", delta: -1.0 }
    ]);
  });

  it("assigns pool with strong positive weight and atomically rolls back signal, weights, event, and audit on Undo", async () => {
    const sig = await makeSignal({ suggestedPool: "product", tags: ["business model", "GTM"] });

    const res = await quickTriageSignal({
      signalId: sig.id,
      action: "pool_assign",
      pool: "engineering"
    });
    createdEventIds.push(res.eventId);

    const updated = await prisma.signal.findUniqueOrThrow({ where: { id: sig.id } });
    expect(updated.finalPool).toBe("engineering");
    expect(updated.humanStatus).toBe("changed");
    expect(updated.status).toBe("confirmed");

    const tagWeight = await prisma.preferenceWeight.findUnique({
      where: { dimension_key: { dimension: "tag", key: "business model" } }
    });
    expect(tagWeight?.weight).toBeCloseTo(1.0, 5);
    expect(tagWeight?.eventCount).toBe(1);

    const undoRes = await undoBehaviorEvent(res.eventId);
    expect(undoRes.ok).toBe(true);

    const restored = await prisma.signal.findUniqueOrThrow({ where: { id: sig.id } });
    expect(restored.finalPool).toBe("product");
    expect(restored.humanStatus).toBe("pending");
    expect(restored.status).toBe("inbox");

    const weightAfter = await prisma.preferenceWeight.findUnique({
      where: { dimension_key: { dimension: "tag", key: "business model" } }
    });
    expect(weightAfter?.weight).toBeCloseTo(0, 5);
    expect(weightAfter?.eventCount).toBe(0);

    const eventAfter = await prisma.behaviorEvent.findUniqueOrThrow({ where: { id: res.eventId } });
    expect(eventAfter.undoneAt).not.toBeNull();

    const undoAudit = await prisma.auditLog.findFirst({
      where: { entityType: "signal", entityId: sig.id, action: "undo" }
    });
    expect(undoAudit).not.toBeNull();

    // Idempotent second undo must not double-subtract weights
    const secondUndo = await undoBehaviorEvent(res.eventId);
    expect(secondUndo.ok).toBe(false);
    const weightAfterSecond = await prisma.preferenceWeight.findUnique({
      where: { dimension_key: { dimension: "tag", key: "business model" } }
    });
    expect(weightAfterSecond?.weight).toBeCloseTo(0, 5);
  });

  it("handles negative feedback low_source_quality without penalizing topic tags and supports undo", async () => {
    const sig = await makeSignal({ tags: ["security"], sourceName: "TestSourceLow" });

    const res = await quickTriageSignal({
      signalId: sig.id,
      action: "dislike_skip",
      negativeReason: "low_source_quality"
    });
    createdEventIds.push(res.eventId);

    const updated = await prisma.signal.findUniqueOrThrow({ where: { id: sig.id } });
    expect(updated.finalPool).toBe("drop");
    expect(updated.readingPackStatus).toBe("not_selected");
    expect(updated.humanStatus).toBe("changed");

    const secWeight = await prisma.preferenceWeight.findUnique({
      where: { dimension_key: { dimension: "tag", key: "security" } }
    });
    expect(secWeight).toBeNull();

    const srcWeight = await prisma.preferenceWeight.findUnique({
      where: { dimension_key: { dimension: "source", key: "TestSourceLow" } }
    });
    expect(srcWeight?.weight).toBeCloseTo(-1.0, 5);

    const undoRes = await undoBehaviorEvent(res.eventId);
    expect(undoRes.ok).toBe(true);
    const restored = await prisma.signal.findUniqueOrThrow({ where: { id: sig.id } });
    expect(restored.finalPool).toBe("product");
    expect(restored.readingPackStatus).toBe("selected");
    expect(restored.humanStatus).toBe("pending");
    const srcWeightAfter = await prisma.preferenceWeight.findUnique({
      where: { dimension_key: { dimension: "source", key: "TestSourceLow" } }
    });
    expect(srcWeightAfter?.weight).toBeCloseTo(0, 5);
  });
});
