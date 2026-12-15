import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { symlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { publishedPair, queueRecoveryControl, readRecoveryOverview, appendUsageEvent, readUsageEvents, type ControlInput } from "@/server/services/dailyRecovery";
import { listLegacyDailyFiles } from "@/server/importers/importSources";

const day = "2026-11-30";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
let root: string;
async function fixture(published = true) {
  const links = JSON.stringify({ id: "stable-id", date: day, title: "Actual source" }) + "\n";
  const report = "## 1. 摘要\n**行业信号**：实际来源\n";
  await mkdir(path.join(root, "state/daily/active"), { recursive: true });
  await mkdir(path.join(root, "state/daily/jobs"), { recursive: true });
  await writeFile(path.join(root, `state/daily/active/${day}-links.jsonl`), links);
  await writeFile(path.join(root, `state/daily/active/${day}-report.md`), report);
  const job = { schema_version: 1, date: day, data_mode: "historical_reconstruction", sources: Object.fromEntries(["aihot", "github", "arxiv"].map((s) => [s, { status: "ok", item_count: 1, reused: true }])), report: { status: published ? "published" : "pending", revision: 1, links_sha256: sha(links), report_sha256: sha(report) }, import: { status: "pending" }, paused: false };
  await writeFile(path.join(root, `state/daily/jobs/${day}.json`), JSON.stringify(job));
  return { job, links, report };
}
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "recovery-ui-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("recovery file contract", () => {
  it("reads one immutable pair only after matching publication hashes", async () => {
    const data = await fixture();
    const pair = await publishedPair(root, day);
    expect(pair.links).toBe(data.links);
    expect(pair.revision).toBe(1);
    await writeFile(path.join(root, `state/daily/active/${day}-links.jsonl`), "changed\n");
    await expect(publishedPair(root, day)).rejects.toThrow(/publication/);
  });
  it("rejects unpublished managed output; permits a complete legacy pair", async () => {
    await fixture(false);
    await expect(publishedPair(root, day)).rejects.toThrow(/publication/);
    await rm(path.join(root, `state/daily/jobs/${day}.json`));
    expect((await publishedPair(root, day)).managed).toBe(false);
  });
  it("fails closed for an existing null marker instead of treating it as legacy", async () => {
    await fixture();
    await writeFile(path.join(root, `state/daily/jobs/${day}.json`), "null");
    await expect(publishedPair(root, day)).rejects.toThrow(/null/);
  });
  it("queues a known action without mutating worker state", async () => {
    await fixture();
    const request = await queueRecoveryControl(root, { date: day, action: "pause", target: "job" });
    expect(request.schema_version).toBe(1);
    expect(JSON.parse(await readFile(path.join(root, `state/daily/jobs/${day}.json`), "utf8")).paused).toBe(false);
    expect(await readdir(path.join(root, "state/daily/control"))).toEqual([request.id + ".json"]);
    await expect(queueRecoveryControl(root, { date: "2026-02-30", action: "pause", target: "job" })).rejects.toThrow();
    await expect(queueRecoveryControl(root, { date: day, action: "retry", target: "../../secret" })).rejects.toThrow();
  });
  it("ignores untrusted extra fields instead of letting callers select control file paths", async () => {
    await fixture();
    const before = await readFile(path.join(root, `state/daily/jobs/${day}.json`), "utf8");
    const input = { date: day, action: "pause", target: "job", id: `../jobs/${day}`, schema_version: 900, created_at: "yesterday" } as ControlInput;
    const request = await queueRecoveryControl(root, input);
    expect(request.id).toMatch(/^[a-f0-9]{32}$/);
    expect(request.schema_version).toBe(1);
    expect(await readFile(path.join(root, `state/daily/jobs/${day}.json`), "utf8")).toBe(before);
  });
  it("routes controls and usage to the shared data root even when only active is linked", async () => {
    await fixture();
    const web = path.join(root, "web");
    await mkdir(path.join(web, "state/daily"), { recursive: true });
    await symlink(path.join(root, "state/daily/active"), path.join(web, "state/daily/active"));
    expect(await listLegacyDailyFiles("-links.jsonl", web)).toEqual([]);
    expect(await listLegacyDailyFiles("-report.md", web)).toEqual([]);
    const request = await queueRecoveryControl(web, { date: day, action: "pause", target: "job" });
    expect(await readdir(path.join(root, "state/daily/control"))).toContain(request.id + ".json");
    await appendUsageEvent(web, { action: "read", report_date: day, entity_type: "daily_report", entity_id: day });
    expect(await readUsageEvents(root)).toHaveLength(1);
  });
  it("rejects stale model approval and accepts exact current candidate fingerprint", async () => {
    await fixture();
    const fp = "a".repeat(64);
    await writeFile(path.join(root, "state/daily/runtime.json"), JSON.stringify({ status: "waiting_model_confirmation", candidate: { fingerprint: fp, model: "chosen" } }));
    await expect(queueRecoveryControl(root, { date: day, action: "model_approve", target: "runtime", fingerprint: "b".repeat(64), choice: "candidate" })).rejects.toThrow(/stale/);
    expect((await queueRecoveryControl(root, { date: day, action: "model_approve", target: "runtime", fingerprint: fp, choice: "candidate" })).fingerprint).toBe(fp);
  });
  it("reports all14 target dates and keeps collection, publication and import separate", async () => {
    await fixture();
    const result = await readRecoveryOverview(root);
    expect(result.targetDates).toHaveLength(14);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0].import.status).toBe("pending");
  });
});

describe("truthful usage ledger", () => {
  it("keeps historical report date separate from actual current action time and deduplicates retries", async () => {
    const first = await appendUsageEvent(root, { action: "read", report_date: day, entity_type: "daily_report", entity_id: day });
    await appendUsageEvent(root, { action: "read", report_date: day, entity_type: "daily_report", entity_id: day });
    const events = await readUsageEvents(root);
    expect(events).toHaveLength(1);
    expect(first.origin).toBe("observed");
    expect(first.report_date).toBe(day);
    expect(first.occurred_at).toBe(first.recorded_at);
    expect(first.occurred_at).not.toContain(day);
  });
  it("requires evidence for historical backfill and never invents recorded_at", async () => {
    const input = { action: "read" as const, report_date: day, entity_type: "daily_report", entity_id: day, origin: "historical_backfill" as const, occurred_at: "2026-11-30T10:00:00+08:00" };
    await expect(appendUsageEvent(root, input)).rejects.toThrow(/evidence/);
    const event = await appendUsageEvent(root, { ...input, evidence: "Local note: line3" });
    expect(event.occurred_at).toBe("2026-11-30T02:00:00.000Z");
    expect(event.recorded_at).not.toBe(event.occurred_at);
  });
});
