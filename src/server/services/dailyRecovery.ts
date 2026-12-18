import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const RECOVERY_DATES = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 10, 30 + i)).toISOString().slice(0, 10));
export const SOURCES = ["aihot", "github", "arxiv"] as const;
export type SourceState = { status: string; item_count: number; reused: boolean; error: string | null; next_retry_at: string | null; fetch_mode: string | null };
export type RecoveryJob = { schema_version: 1; date: string; data_mode: string; sources: Record<typeof SOURCES[number], SourceState>; report: { status: string; revision?: number; links_sha256?: string; report_sha256?: string; generated_at?: string; error?: string }; import: { status: string; error?: string }; paused: boolean; updated_at?: string };
export type RuntimeConfig = { model: string | null; provider: string; cli_version: string; fingerprint: string };
export type RuntimeState = { status: string; message: string | null; active: RuntimeConfig | null; candidate: RuntimeConfig | null; notificationOK: boolean };
export type ControlInput = { date: string; action: string; target: string; fingerprint?: string; choice?: string };
export type PublishedPair = { date: string; links: string; report: string; links_sha256: string; report_sha256: string; revision: number | null; managed: boolean };
export const checksum = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const obj = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid state object");
  return value as Record<string, unknown>;
};
const str = (value: unknown) => typeof value === "string" ? value : undefined;
const missing = (e: unknown) => e instanceof Error && "code" in e && e.code === "ENOENT";
export function validDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + "T00:00:00Z")) || new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value) throw new Error("Invalid calendar date");
  return value;
}
// Both a whole-state symlink and an active-only symlink must share one control/usage root.
export async function dailyDataRoot(root = process.cwd()): Promise<string> {
  let active: string;
  try { active = await realpath(path.join(root, "state/daily/active")); }
  catch (e) { if (missing(e)) return root; throw e; }
  const dataRoot = path.resolve(active, "../../..");
  if (path.join(dataRoot, "state/daily/active") !== active) throw new Error("Non-canonical daily data path");
  return dataRoot;
}
export async function readState(file: string): Promise<unknown | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (value === null) throw new Error("Invalid null state file");
    return value;
  }
  catch (e) { if (missing(e)) return null; throw e; }
}
async function names(dir: string) {
  try { return (await readdir(dir)).sort(); } catch (e) { if (missing(e)) return []; throw e; }
}
export async function recoveryJob(root: string, date: string): Promise<RecoveryJob> {
  root = await dailyDataRoot(root);
  validDate(date);
  const value = obj(await readState(path.join(root, "state/daily/jobs", date + ".json")));
  if (value.schema_version !== 1 || value.date !== date || typeof value.paused !== "boolean") throw new Error("Invalid or unknown job");
  const source = obj(value.sources);
  const pairs = SOURCES.map((name) => {
    const s = obj(source[name]);
    if (typeof s.status !== "string" || typeof s.item_count !== "number") throw new Error("Invalid source state");
    return [name, { status: s.status, item_count: s.item_count, reused: s.reused === true, error: str(s.error) ?? null, next_retry_at: str(s.next_retry_at) ?? null, fetch_mode: str(s.fetch_mode) ?? null }] as const;
  });
  const report = obj(value.report), imported = obj(value.import);
  if (typeof report.status !== "string" || typeof imported.status !== "string") throw new Error("Invalid job stage");
  return { schema_version: 1, date, data_mode: str(value.data_mode) ?? "unknown", sources: Object.fromEntries(pairs) as RecoveryJob["sources"], paused: value.paused, updated_at: str(value.updated_at), report: { status: report.status, revision: typeof report.revision === "number" ? report.revision : undefined, links_sha256: str(report.links_sha256), report_sha256: str(report.report_sha256), generated_at: str(report.generated_at), error: str(report.error) }, import: { status: imported.status, error: str(imported.error) } };
}
export async function runtimeState(root: string): Promise<RuntimeState | null> {
  root = await dailyDataRoot(root);
  const raw = await readState(path.join(root, "state/daily/runtime.json"));
  if (raw === null) return null;
  const value = obj(raw);
  function config(input: unknown): RuntimeConfig | null {
    if (!input) return null;
    const c = obj(input);
    if (typeof c.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(c.fingerprint)) throw new Error("Invalid runtime fingerprint");
    return { model: str(c.model) ?? null, provider: str(c.provider) ?? "unknown", cli_version: str(c.cli_version) ?? "unknown", fingerprint: c.fingerprint };
  }
  const notice = value.notification ? obj(value.notification) : {};
  return { status: str(value.status) ?? "unknown", message: str(value.message) ?? null, active: config(value.active), candidate: config(value.candidate), notificationOK: notice.ok === true };
}
export async function publishedPair(root: string, date: string): Promise<PublishedPair> {
  root = await dailyDataRoot(root);
  validDate(date);
  const base = path.join(root, "state/daily/active", date);
  const [links, report] = await Promise.all([readFile(base + "-links.jsonl", "utf8"), readFile(base + "-report.md", "utf8")]);
  if (!links.trim() || !report.trim()) throw new Error("Empty publication pair");
  const links_sha256 = checksum(links), report_sha256 = checksum(report);
  const marker = await readState(path.join(root, "state/daily/jobs", date + ".json"));
  if (marker === null) return { date, links, report, links_sha256, report_sha256, revision: null, managed: false };
  const job = await recoveryJob(root, date);
  if (job.report.status !== "published" || !Number.isInteger(job.report.revision) || (job.report.revision ?? 0) < 1 || job.report.links_sha256 !== links_sha256 || job.report.report_sha256 !== report_sha256) throw new Error("Incomplete or changed publication");
  return { date, links, report, links_sha256, report_sha256, revision: job.report.revision ?? null, managed: true };
}
export async function queueRecoveryControl(root: string, input: ControlInput) {
  root = await dailyDataRoot(root);
  const targets: Record<string, readonly string[]> = { retry: ["job", "sources", ...SOURCES, "report", "import"], pause: ["job"], resume: ["job"], model_approve: ["runtime"] };
  validDate(input.date);
  await recoveryJob(root, input.date);
  if (!targets[input.action]?.includes(input.target)) throw new Error("Invalid action/target");
  if (input.action === "model_approve") {
    const runtime = await runtimeState(root);
    if (!input.fingerprint || runtime?.candidate?.fingerprint !== input.fingerprint || !["waiting_model_confirmation", "paused"].includes(runtime.status)) throw new Error("stale runtime approval");
    if (!["candidate", "previous", "pause"].includes(input.choice ?? "")) throw new Error("Invalid approval choice");
    if (input.choice === "previous" && !runtime.active) throw new Error("No previous approved model");
  } else if (input.fingerprint || input.choice) throw new Error("Unexpected model fields");
  const request = { schema_version: 1, id: randomUUID().replaceAll("-", ""), created_at: new Date().toISOString(), date: input.date, action: input.action, target: input.target, ...(input.action === "model_approve" ? { fingerprint: input.fingerprint, choice: input.choice } : {}) };
  const dir = path.join(root, "state/daily/control");
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, request.id + ".json"), temp = target + ".tmp";
  await writeFile(temp, JSON.stringify(request) + "\n", { flag: "wx", mode: 0o600 });
  await rename(temp, target);
  return request;
}
export async function readRecoveryOverview(root = process.cwd()) {
  root = await dailyDataRoot(root);
  const jobs: RecoveryJob[] = [], errors: string[] = [];
  for (const file of await names(path.join(root, "state/daily/jobs"))) {
    if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(file)) continue;
    try { jobs.push(await recoveryJob(root, file.slice(0, 10))); }
    catch { errors.push("无法读取任务状态：" + file.slice(0, 10)); }
  }
  let runtime: RuntimeState | null = null;
  try { runtime = await runtimeState(root); } catch { errors.push("模型状态文件需要检查"); }
  const controls = await names(path.join(root, "state/daily/control"));
  const results: { id: string; status: string; error?: string; processed_at: string }[] = [];
  for (const file of (await names(path.join(root, "state/daily/control-results"))).filter((f) => f.endsWith(".json"))) {
    try { const r = obj(await readState(path.join(root, "state/daily/control-results", file))); results.push({ id: str(r.id) ?? file, status: str(r.status) ?? "unknown", error: str(r.error), processed_at: str(r.processed_at) ?? "" }); }
    catch { errors.push("无法读取操作结果"); }
  }
  let schedulerEnabled = false;
  try { const scheduler = await readState(path.join(root, "state/daily/scheduler.json")); schedulerEnabled = scheduler !== null && obj(scheduler).enabled === true; }
  catch { errors.push("无法验证恢复调度状态"); }
  return { targetDates: RECOVERY_DATES, jobs, runtime, pendingControls: controls.filter((f) => /\.(json|processing)$/.test(f)).length, controlResults: results.sort((a, b) => b.processed_at.localeCompare(a.processed_at)).slice(0, 10), errors, schedulerEnabled };
}

export type UsageEvent = { event_id: string; action: "view" | "read" | "confirm" | "task_completed"; report_date: string; entity_type: string; entity_id: string; occurred_at: string; recorded_at: string; origin: "observed" | "historical_backfill"; evidence: string | null };
export type UsageInput = Pick<UsageEvent, "action" | "report_date" | "entity_type" | "entity_id"> & Partial<Pick<UsageEvent, "origin" | "occurred_at" | "evidence">>;
export async function readUsageEvents(root: string): Promise<UsageEvent[]> {
  root = await dailyDataRoot(root);
  let text: string;
  try { text = await readFile(path.join(root, "state/usage/events.jsonl"), "utf8"); } catch (e) { if (missing(e)) return []; throw e; }
  const events = new Map<string, UsageEvent>();
  for (const line of text.split("\n").filter((s) => s.trim())) {
    const v = obj(JSON.parse(line));
    if (typeof v.event_id !== "string" || typeof v.report_date !== "string" || typeof v.occurred_at !== "string" || typeof v.recorded_at !== "string" || !["view", "read", "confirm", "task_completed"].includes(String(v.action)) || !["observed", "historical_backfill"].includes(String(v.origin))) throw new Error("Invalid usage ledger record");
    if (!events.has(v.event_id)) events.set(v.event_id, v as UsageEvent);
  }
  return [...events.values()];
}
export async function appendUsageEvent(root: string, input: UsageInput): Promise<UsageEvent> {
  root = await dailyDataRoot(root);
  validDate(input.report_date);
  if (!["view", "read", "confirm", "task_completed"].includes(input.action) || !/^[A-Za-z_]{1,40}$/.test(input.entity_type) || !input.entity_id || input.entity_id.length > 200) throw new Error("Invalid usage action");
  const origin = input.origin ?? "observed", now = new Date().toISOString();
  if (!["observed", "historical_backfill"].includes(origin)) throw new Error("Invalid usage origin");
  if (origin === "observed" && input.occurred_at) throw new Error("Observed actions use actual server time");
  if (origin === "historical_backfill" && (!input.evidence?.trim() || !input.occurred_at)) throw new Error("Historical backfill requires evidence and occurrence time");
  const occurred = origin === "observed" ? now : new Date(input.occurred_at ?? "").toISOString();
  if (occurred > now || (input.evidence?.length ?? 0) > 1000) throw new Error("Invalid occurrence time or evidence");
  const period = input.action === "view" ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date()) : "once";
  const key = [origin, input.action, input.report_date, input.entity_type, input.entity_id, origin === "observed" ? period : occurred + input.evidence].join("|");
  const id = checksum(key), existing = (await readUsageEvents(root)).find((e) => e.event_id === id);
  if (existing) return existing;
  const event: UsageEvent = { event_id: id, action: input.action, report_date: input.report_date, entity_type: input.entity_type, entity_id: input.entity_id, occurred_at: occurred, recorded_at: now, origin, evidence: input.evidence?.trim() || null };
  const line = JSON.stringify(event) + "\n";
  if (Buffer.byteLength(line) > 4096) throw new Error("Usage event too large");
  const dir = path.join(root, "state/usage");
  await mkdir(dir, { recursive: true });
  const file = await open(path.join(dir, "events.jsonl"), "a", 0o600);
  try { await file.write(line); await file.sync(); } finally { await file.close(); }
  return event;
}
