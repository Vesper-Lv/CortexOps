import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadPodcastEpisodes } from "@/server/services/podcasts";
import { loadModelsMonitorData } from "@/server/services/modelsMonitor";

describe("v1.1 Podcasts and Models Monitor readers", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "cortexops-v11-readers-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads Podwise episodes.jsonl and gracefully handles missing files", async () => {
    expect(await loadPodcastEpisodes(root)).toEqual([]);

    await mkdir(path.join(root, "state/podcasts"), { recursive: true });
    await writeFile(
      path.join(root, "state/podcasts/episodes.jsonl"),
      JSON.stringify({
        episode_id: "ep-1",
        podcast_name: "Lenny's Podcast",
        language: "en",
        title: "AI Pricing Playbook",
        published_at: "2026-12-17T08:00:00Z",
        podwise_url: "https://podwise.ai/dashboard/episodes/ep-1",
        summary_zh: "拆解 2B AI 定价从席位到按结果计费的跃迁。",
        key_takeaways: ["outcome-based pricing 正在起量"],
        chapters: [{ title: "Pricing Shift", start_time: "05:10", summary: "核心对比" }],
        qa: [{ question: "如何定价？", answer: "先锚定可量化 ROI。" }]
      }) + "\n"
    );

    const episodes = await loadPodcastEpisodes(root);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({
      id: "ep-1",
      podcastName: "Lenny's Podcast",
      publishedAt: "2026-12-17",
      keyTakeaways: ["outcome-based pricing 正在起量"]
    });
    expect(episodes[0]?.chapters).toHaveLength(1);
    expect(episodes[0]?.qa).toHaveLength(1);
  });

  it("reads Models snapshot.json (USD + CNY) and recent 14-day changelog diffs", async () => {
    const empty = await loadModelsMonitorData(root);
    expect(empty.snapshot).toBeNull();
    expect(empty.recentDiffCount).toBe(0);

    await mkdir(path.join(root, "state/models"), { recursive: true });
    await writeFile(
      path.join(root, "state/models/snapshot.json"),
      JSON.stringify({
        fetched_at: "2026-12-18T08:00:00Z",
        fx_rate_usd_cny: 6.713,
        models: [
          {
            id: "google/gemini-2.5-pro",
            vendor: "Google",
            name: "Gemini 2.5 Pro",
            context_length: 1000000,
            input_usd_per_1m: 1.25,
            output_usd_per_1m: 10.0
          }
        ]
      })
    );
    const today = new Date().toISOString().slice(0, 10);
    await writeFile(
      path.join(root, "state/models/changelog.jsonl"),
      JSON.stringify({
        date: today,
        change_type: "price_drop",
        vendor: "Google",
        model_id: "google/gemini-2.5-pro",
        model_name: "Gemini 2.5 Pro",
        summary: "输出价格下调 20%"
      }) + "\n"
    );

    const data = await loadModelsMonitorData(root);
    expect(data.snapshot?.total_models).toBe(1);
    expect(data.snapshot?.models[0]?.input_cny_per_1m).toBeCloseTo(8.39, 1);
    expect(data.recentDiffCount).toBe(1);
  });
});
