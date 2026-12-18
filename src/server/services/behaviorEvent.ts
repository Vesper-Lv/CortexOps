import { prisma } from "@/server/db";
import { nextSignalVersion } from "@/server/signalVersion";
import { parseSignalRaw } from "@/server/signalRaw";
import { syncSignalToCandidate } from "@/server/services/candidateSync";
import { computeHumanStatusOnFinalize, extractInitialFromRaw } from "@/server/services/review";
import { assertValidPool } from "@/shared/poolOptions";
import { computeStatusOnFinalize } from "@/shared/signalStatus";

export type FeedbackTier = "strong_positive" | "explicit_positive" | "negative" | "neutral";
export type NegativeReason = "topic_not_interested" | "too_shallow" | "low_source_quality";
export type TriageActionType =
  | "pool_assign"
  | "like"
  | "dislike_skip"
  | "remove_from_pack"
  | "set_priority";

export type WeightDelta = {
  dimension: "tag" | "source";
  key: string;
  delta: number;
};

export type SignalPreState = {
  finalPool: string | null;
  humanStatus: string | null;
  priority: string | null;
  readingPackStatus: string | null;
  status: string | null;
};

type EventSnapshot = {
  signalBefore: SignalPreState;
  deltas: WeightDelta[];
};

export function computeWeightDeltas(
  tier: FeedbackTier,
  negativeReason: NegativeReason | null,
  tags: string[],
  sourceName: string | null | undefined
): WeightDelta[] {
  const uniqueTags = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
  const cleanSource = sourceName?.trim() || "";
  const deltas: WeightDelta[] = [];

  let tagDelta = 0;
  let sourceDelta = 0;

  if (tier === "strong_positive") {
    tagDelta = 1.0;
    sourceDelta = 0.5;
  } else if (tier === "explicit_positive") {
    tagDelta = 0.5;
    sourceDelta = 0.3;
  } else if (tier === "negative") {
    if (negativeReason === "too_shallow") {
      tagDelta = -0.3;
      sourceDelta = -0.5;
    } else if (negativeReason === "low_source_quality") {
      tagDelta = 0;
      sourceDelta = -1.0;
    } else {
      // default: topic_not_interested
      tagDelta = -1.0;
      sourceDelta = -0.2;
    }
  }

  if (tagDelta !== 0) {
    for (const tag of uniqueTags) {
      deltas.push({ dimension: "tag", key: tag, delta: tagDelta });
    }
  }
  if (sourceDelta !== 0 && cleanSource) {
    deltas.push({ dimension: "source", key: cleanSource, delta: sourceDelta });
  }
  return deltas;
}

export type QuickTriageInput =
  | { signalId: string; action: "pool_assign"; pool: "product" | "engineering" | "paper" }
  | { signalId: string; action: "like" }
  | { signalId: string; action: "dislike_skip"; negativeReason: NegativeReason }
  | { signalId: string; action: "remove_from_pack" }
  | { signalId: string; action: "set_priority"; priority: string };

export type QuickTriageResult = {
  ok: true;
  eventId: string;
  signalId: string;
  label: string;
};

const POOL_LABELS: Record<string, string> = {
  product: "产品池",
  engineering: "工程池",
  paper: "论文池"
};

const NEGATIVE_LABELS: Record<NegativeReason, string> = {
  topic_not_interested: "方向不关注",
  too_shallow: "内容太浅",
  low_source_quality: "源质量低"
};

export async function quickTriageSignal(input: QuickTriageInput): Promise<QuickTriageResult> {
  if (input.action === "pool_assign") {
    assertValidPool(input.pool);
  }

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE "Signal" SET "id" = "id" WHERE "id" = ${input.signalId}`;
    const signal = await tx.signal.findUnique({ where: { id: input.signalId } });
    if (!signal) throw new Error(`Signal not found: ${input.signalId}`);

    const signalBefore: SignalPreState = {
      finalPool: signal.finalPool,
      humanStatus: signal.humanStatus,
      priority: signal.priority,
      readingPackStatus: signal.readingPackStatus,
      status: signal.status
    };

    const raw = parseSignalRaw(signal.rawJson);
    const initial = extractInitialFromRaw(signal.rawJson);
    const tags = raw.contentTags ?? [];
    const sourceName = signal.sourceName ?? null;

    let tier: FeedbackTier = "neutral";
    let negativeReason: NegativeReason | null = null;
    let nextState: SignalPreState = { ...signalBefore };
    let label = "已更新";

    if (input.action === "pool_assign") {
      tier = "strong_positive";
      const nextHumanStatus = computeHumanStatusOnFinalize({
        suggestedPool: signal.suggestedPool,
        finalPool: input.pool,
        priority: signal.priority,
        initialPriority: initial.priority,
        readingPackStatus: signal.readingPackStatus,
        initialReadingPackStatus: initial.readingPackStatus
      });
      nextState = {
        ...signalBefore,
        finalPool: input.pool,
        humanStatus: nextHumanStatus,
        status: computeStatusOnFinalize(input.pool)
      };
      label = `已入${POOL_LABELS[input.pool] ?? input.pool}`;
    } else if (input.action === "like") {
      tier = "explicit_positive";
      label = "已点赞 👍";
    } else if (input.action === "dislike_skip") {
      tier = "negative";
      negativeReason = input.negativeReason;
      nextState = {
        ...signalBefore,
        finalPool: "drop",
        readingPackStatus: "not_selected",
        humanStatus: "changed",
        status: "dropped"
      };
      label = `已跳过（${NEGATIVE_LABELS[input.negativeReason]}）`;
    } else if (input.action === "remove_from_pack") {
      tier = "neutral";
      nextState = {
        ...signalBefore,
        readingPackStatus: "not_selected",
        humanStatus: "pending"
      };
      label = "已移出今日队列";
    } else if (input.action === "set_priority") {
      tier = "neutral";
      nextState = {
        ...signalBefore,
        priority: input.priority
      };
      label = `已改优先级为 ${input.priority}`;
    }

    const deltas = computeWeightDeltas(tier, negativeReason, tags, sourceName);
    const totalDelta = deltas.reduce((sum, d) => sum + d.delta, 0);

    const updatedSignal = await tx.signal.update({
      where: { id: signal.id },
      data: {
        ...nextState,
        updatedAt: nextSignalVersion(signal.updatedAt)
      }
    });

    if (input.action === "pool_assign" || input.action === "dislike_skip") {
      await syncSignalToCandidate(updatedSignal.id, tx);
    }

    for (const d of deltas) {
      await tx.preferenceWeight.upsert({
        where: { dimension_key: { dimension: d.dimension, key: d.key } },
        create: { dimension: d.dimension, key: d.key, weight: d.delta, eventCount: 1 },
        update: { weight: { increment: d.delta }, eventCount: { increment: 1 } }
      });
    }

    const snapshot: EventSnapshot = { signalBefore, deltas };
    const event = await tx.behaviorEvent.create({
      data: {
        signalId: signal.id,
        action: input.action,
        tier,
        negativeReason,
        weightDelta: totalDelta,
        tagsJson: JSON.stringify(tags),
        sourceName,
        snapshotJson: JSON.stringify(snapshot)
      }
    });

    await tx.auditLog.create({
      data: {
        entityType: "signal",
        entityId: signal.id,
        action: `triage_${input.action}`,
        fromValue: JSON.stringify(signalBefore),
        toValue: JSON.stringify(nextState),
        rationale: negativeReason ? `negative:${negativeReason}` : label
      }
    });

    return { ok: true, eventId: event.id, signalId: signal.id, label };
  });
}

export async function undoBehaviorEvent(
  eventId: string
): Promise<{ ok: boolean; message: string; signalId?: string }> {
  return prisma.$transaction(async (tx) => {
    const event = await tx.behaviorEvent.findUnique({ where: { id: eventId } });
    if (!event) {
      return { ok: false, message: "未找到可撤回的操作记录。" };
    }
    if (event.undoneAt) {
      return { ok: false, message: "该操作已撤回。" };
    }

    // Lock the BehaviorEvent row and ensure idempotency under concurrency
    const claimed = await tx.behaviorEvent.updateMany({
      where: { id: event.id, undoneAt: null },
      data: { undoneAt: new Date() }
    });
    if (claimed.count !== 1) {
      return { ok: false, message: "该操作已撤回。" };
    }

    const snapshot = JSON.parse(event.snapshotJson) as EventSnapshot;
    const signal = await tx.signal.findUnique({ where: { id: event.signalId } });
    if (!signal) {
      throw new Error(`Signal missing during undo: ${event.signalId}`);
    }

    const restored = await tx.signal.update({
      where: { id: signal.id },
      data: {
        finalPool: snapshot.signalBefore.finalPool,
        humanStatus: snapshot.signalBefore.humanStatus,
        priority: snapshot.signalBefore.priority,
        readingPackStatus: snapshot.signalBefore.readingPackStatus,
        status: snapshot.signalBefore.status,
        updatedAt: nextSignalVersion(signal.updatedAt)
      }
    });

    for (const d of snapshot.deltas) {
      const existing = await tx.preferenceWeight.findUnique({
        where: { dimension_key: { dimension: d.dimension, key: d.key } }
      });
      if (existing) {
        await tx.preferenceWeight.update({
          where: { id: existing.id },
          data: {
            weight: existing.weight - d.delta,
            eventCount: Math.max(0, existing.eventCount - 1)
          }
        });
      }
    }

    await tx.auditLog.create({
      data: {
        entityType: "signal",
        entityId: restored.id,
        action: "undo",
        fromValue: JSON.stringify({
          finalPool: signal.finalPool,
          humanStatus: signal.humanStatus,
          priority: signal.priority,
          readingPackStatus: signal.readingPackStatus,
          status: signal.status
        }),
        toValue: JSON.stringify(snapshot.signalBefore),
        rationale: `undo:${event.action}:${event.id}`
      }
    });

    return { ok: true, message: "已撤回刚才的操作。", signalId: restored.id };
  });
}
