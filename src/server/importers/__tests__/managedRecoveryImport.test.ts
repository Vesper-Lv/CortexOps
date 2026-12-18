import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { importRecoveryDate } from "@/server/importers/managedRecoveryImport";
let root: string;
const day = "2026-11-30";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "managed-import-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
async function fixture(bad = false) {
 const links = JSON.stringify({ id: "stable", date: day, priority: "P1", title: "Verified source", canonical_key: "https://example.org/a" }) + (bad ? "\n{broken}\n" : "\n");
 const report = "## 1. 摘要\n" + ["行业信号", "工程信号", "研究信号", "工作流信号", "风险提示"].map((s) => `**${s}**：来源可核对\n`).join("");
 await mkdir(path.join(root,"state/daily/active"),{recursive:true});await mkdir(path.join(root,"state/daily/jobs"),{recursive:true});
 await writeFile(path.join(root,`state/daily/active/${day}-links.jsonl`),links);await writeFile(path.join(root,`state/daily/active/${day}-report.md`),report);
 await writeFile(path.join(root,`state/daily/jobs/${day}.json`),JSON.stringify({schema_version:1,date:day,paused:false,sources:Object.fromEntries(["aihot","github","arxiv"].map(s=>[s,{status:"ok",item_count:1}])),report:{status:"published",revision:2,links_sha256:hash(links),report_sha256:hash(report)},import:{status:"pending"}}));
}
function fakeClient() {
 const tx={importRun:{create:vi.fn(async()=>({id:"run"})),update:vi.fn()},signal:{create:vi.fn(),update:vi.fn(),findMany:vi.fn().mockResolvedValue([]),updateMany:vi.fn().mockResolvedValue({count:1}),findUnique:vi.fn()},auditLog:{findFirst:vi.fn()},candidate:{upsert:vi.fn()},dailyReport:{upsert:vi.fn()}};
 const transaction=vi.fn(async(fn:(v:unknown)=>Promise<unknown>)=>fn(tx));
 return {client:{$transaction:transaction} as unknown as PrismaClient,tx,transaction};
}
it("returns an exact published-version receipt and preserves human fields on updates", async()=>{
 await fixture();const {client,tx,transaction}=fakeClient();
 const updatedAt = new Date("2026-12-17T00:00:00Z");
 tx.signal.findUnique.mockResolvedValue({ id: "existing", humanStatus: "confirmed", rawJson: "{}", updatedAt });
 const newerVersion = new Date(Date.now() + 1000);
 tx.signal.findMany.mockResolvedValue([{ id: "superseded", updatedAt: newerVersion }]);
 const receipt=await importRecoveryDate(root,day,client);
 expect(transaction).toHaveBeenCalledTimes(1);expect(receipt).toMatchObject({date:day,revision:2,importedSignals:1,errors:[]});expect(receipt.links_sha256).toHaveLength(64);
 expect(tx.signal.findUnique).toHaveBeenCalledWith({where:{recordKey:"daily:stable"}});
 const update = tx.signal.updateMany.mock.calls.find(([call]) => call.where.id === "existing")?.[0];
 expect(update).toMatchObject({where:{id:"existing", updatedAt, rawJson:"{}"}});
 expect(update?.data).not.toHaveProperty("priority");expect(tx.dailyReport.upsert).toHaveBeenCalledTimes(1);
 expect(tx.signal.findMany).toHaveBeenCalledWith({where:{stream:"daily",date:day,recordKey:{notIn:["daily:stable"]}},select:{id:true,updatedAt:true}});
 expect(tx.signal.update).toHaveBeenCalledWith({where:{id:"superseded"},data:{stream:"daily_revision",updatedAt:new Date(newerVersion.getTime()+1)}});
});
it("rejects an invalid row before any database writes",async()=>{
 await fixture(true);const {client,transaction}=fakeClient();await expect(importRecoveryDate(root,day,client)).rejects.toThrow(/JSONL/);expect(transaction).not.toHaveBeenCalled();
});
it("does not acknowledge or commit a changed publication",async()=>{
 await fixture();const {client,tx}=fakeClient();tx.dailyReport.upsert.mockImplementation(async()=>{await writeFile(path.join(root,`state/daily/active/${day}-links.jsonl`),"changed");});
 await expect(importRecoveryDate(root,day,client)).rejects.toThrow(/publication/);
});

it("propagates exhausted row retries inside the managed transaction", async () => {
 await fixture();
 const { client, tx } = fakeClient();
 tx.signal.findUnique.mockResolvedValue({ id: "existing", humanStatus: "confirmed", rawJson: "{}", updatedAt: new Date() });
 tx.signal.updateMany.mockResolvedValue({ count: 0 });
 await expect(importRecoveryDate(root, day, client)).rejects.toThrow("Signal changed during import");
 expect(tx.signal.updateMany).toHaveBeenCalledTimes(5);
 expect(tx.dailyReport.upsert).not.toHaveBeenCalled();
 expect(tx.importRun.update).not.toHaveBeenCalled();
});

it("imports v1.1 Plan B three-piece daily report cleanly without five-part error", async () => {
 const links = JSON.stringify({ id: "planb-1", date: day, priority: "P0", title: "Plan B Item", canonical_key: "https://example.org/b", reading_pack_status: "selected", triage_layer: "shortlist" }) + "\n";
 const report = [
  "# 今日 AI PM 行业雷达",
  "",
  "## 1. 30 秒早报",
  "",
  "**今日 3 件最值得知道的事**：",
  "- **Stripe Agent 计费**：单日调用增长 3 倍。",
  "",
  "**商业化 / GTM 观察**：",
  "按结果计费在 2B 场景渗透加快。",
  "",
  "**值得试或需要警惕的 1–2 个点**：",
  "- 试点用量计费模型。",
  "",
  "## 2. 今日决策队列（Shortlist，上限 10 条）"
 ].join("\n");
 await mkdir(path.join(root, "state/daily/active"), { recursive: true });
 await mkdir(path.join(root, "state/daily/jobs"), { recursive: true });
 await writeFile(path.join(root, `state/daily/active/${day}-links.jsonl`), links);
 await writeFile(path.join(root, `state/daily/active/${day}-report.md`), report);
 await writeFile(
  path.join(root, `state/daily/jobs/${day}.json`),
  JSON.stringify({
   schema_version: 1,
   date: day,
   paused: false,
   sources: Object.fromEntries(["aihot", "github", "arxiv"].map((s) => [s, { status: "ok", item_count: 1 }])),
   report: { status: "published", revision: 3, links_sha256: hash(links), report_sha256: hash(report) },
   import: { status: "pending" }
  })
 );
 const { client, tx } = fakeClient();
 const receipt = await importRecoveryDate(root, day, client);
 expect(receipt.revision).toBe(3);
 expect(receipt.importedSignals).toBe(1);
 expect(tx.dailyReport.upsert).toHaveBeenCalledTimes(1);
 const savedSections = JSON.parse(tx.dailyReport.upsert.mock.calls[0][0].create.fivePartJson);
 expect(savedSections).toHaveLength(3);
 expect(savedSections.map((s: { key: string }) => s.key)).toEqual(["top3", "gtm", "watch"]);
});
