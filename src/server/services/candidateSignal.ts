import type { Candidate, Prisma, Signal } from "@prisma/client";
import { parseSignalRaw } from "@/server/signalRaw";

type CandidateIdentity = Pick<Candidate, "id" | "recordKey" | "date" | "canonicalKey" | "externalId">;

function signalLookup(candidate: CandidateIdentity): Prisma.SignalWhereInput | undefined {
  if (candidate.recordKey.startsWith("signal-sync:")) {
    return { recordKey: candidate.recordKey.slice("signal-sync:".length) };
  }

  // Pool imports denote an occurrence on a specific daily stream date.
  const { date, externalId, canonicalKey } = candidate;
  if (!date || (!externalId && !canonicalKey)) return undefined;
  return {
    stream: "daily", date,
    OR: [...(externalId ? [{ externalId }] : []), ...(canonicalKey ? [{ canonicalKey }] : [])]
  };
}

function matches(candidate: CandidateIdentity, signal: Signal) {
  if (candidate.recordKey.startsWith("signal-sync:")) {
    return candidate.recordKey === `signal-sync:${signal.recordKey}`;
  }
  if (signal.stream !== "daily" || candidate.date !== signal.date || !candidate.date) return false;
  const { externalId, canonicalKey } = candidate;
  if (externalId && signal.externalId && externalId !== signal.externalId) return false;
  if (canonicalKey && signal.canonicalKey && canonicalKey !== signal.canonicalKey) return false;
  return Boolean((externalId && externalId === signal.externalId) ||
    (canonicalKey && canonicalKey === signal.canonicalKey));
}

async function resolveCandidateSignals(db: Prisma.TransactionClient, candidates: CandidateIdentity[]) {
  const queries = candidates.flatMap((candidate) => signalLookup(candidate) ?? []);
  const resolved = new Map<string, Signal>();
  // Limit the number of OR clauses in each SQLite query.
  const signals = new Map<string, Signal>();
  for (let offset = 0; offset < queries.length; offset += 100) {
    for (const signal of await db.signal.findMany({ where: { OR: queries.slice(offset, offset + 100) } })) {
      signals.set(signal.id, signal);
    }
  }
  for (const candidate of candidates) {
    const matchesForCandidate = Array.from(signals.values()).filter((signal) => matches(candidate, signal));
    const [signal] = matchesForCandidate;
    if (signal && matchesForCandidate.length === 1) resolved.set(candidate.id, signal);
  }
  return resolved;
}

export async function groupSourceCandidates(db: Prisma.TransactionClient, signals: Iterable<Signal>) {
  const unique = new Map(Array.from(signals, (signal) => [signal.id, signal]));
  const queries: Prisma.CandidateWhereInput[] = [];
  for (const signal of unique.values()) {
    const { date, externalId, canonicalKey } = signal;
    const identities = [...(externalId ? [{ externalId }] : []), ...(canonicalKey ? [{ canonicalKey }] : [])];
    queries.push({ recordKey: `signal-sync:${signal.recordKey}` });
    if (signal.stream === "daily" && date && identities.length) queries.push({ date, OR: identities });
  }
  const candidates = new Map<string, Candidate>();
  for (let offset = 0; offset < queries.length; offset += 100) {
    const rows = await db.candidate.findMany({
      where: { OR: queries.slice(offset, offset + 100) }
    });
    for (const row of rows) candidates.set(row.id, row);
  }
  const resolved = await resolveCandidateSignals(db, [...candidates.values()]);
  const groups = new Map<string, Candidate[]>();
  for (const candidate of [...candidates.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const signal = resolved.get(candidate.id);
    if (!signal || !unique.has(signal.id)) continue;
    const siblings = groups.get(signal.id) ?? [];
    siblings.push(candidate);
    groups.set(signal.id, siblings);
  }
  for (const [signalId, siblings] of groups) {
    const externalIds = new Set(siblings.flatMap(({ externalId }) => externalId ? [externalId] : []));
    const canonicalKeys = new Set(siblings.flatMap(({ canonicalKey }) => canonicalKey ? [canonicalKey] : []));
    if (externalIds.size > 1 || canonicalKeys.size > 1) {
      // If the Signal lacks a key, conflicting pool rows cannot establish a shared identity.
      const signal = unique.get(signalId);
      groups.set(signalId, siblings.filter(({ recordKey }) => recordKey === `signal-sync:${signal?.recordKey}`));
    }
  }
  return groups;
}

export async function resolveCandidateSourceGroups(db: Prisma.TransactionClient, candidates: CandidateIdentity[]) {
  const signals = await resolveCandidateSignals(db, candidates);
  const groups = await groupSourceCandidates(db, signals.values());
  const groupedIds = new Set([...groups.values()].flatMap((rows) => rows.map(({ id }) => id)));
  for (const id of signals.keys()) {
    if (!groupedIds.has(id)) signals.delete(id);
  }
  return { signals, groups };
}

// Older promotions can leave a task linked only to a pool row.
export async function findLegacySourceTasks(db: Prisma.TransactionClient, groups: Map<string, Candidate[]>) {
  const signalIds = new Map<string, string>();
  for (const [signalId, candidates] of groups) {
    for (const candidate of candidates) signalIds.set(candidate.id, signalId);
  }
  const tasks = signalIds.size ? await db.task.findMany({
    where: { linkedCandidateId: { in: [...signalIds.keys()] }, linkedSignalId: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }]
  }) : [];
  return tasks.flatMap((task) => {
    const signalId = task.linkedCandidateId ? signalIds.get(task.linkedCandidateId) : undefined;
    return signalId ? [{ signalId, task }] : [];
  });
}

export function sourceBlocksPractice(row: Signal | Candidate) {
  if (row.humanStatus === "rejected" || row.status === "done") return true;
  const pool = row.finalPool ?? ("poolName" in row ? row.poolName : null);
  const excludedPool = ["archive", "drop", "reject"].includes(pool ?? "");
  if ((row.humanStatus ?? "pending") !== "pending") {
    return excludedPool || ["archived", "dropped", "rejected"].includes(row.status ?? "");
  }
  // A pending Signal can carry an explicit pool override in a human draft.
  return !("poolName" in row) && excludedPool && pool !== parseSignalRaw(row.rawJson).aiFinalPool;
}
