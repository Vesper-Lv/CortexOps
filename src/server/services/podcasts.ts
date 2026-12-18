import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveCortexDataRoot } from "@/server/services/globalSearch";

export type PodcastChapter = {
  title: string;
  summary?: string;
  start_time?: string;
};

export type PodcastQA = {
  question: string;
  answer: string;
};

export type PodcastEpisode = {
  id: string;
  podcastName: string;
  language: string;
  title: string;
  publishedAt: string;
  podwiseUrl: string;
  summaryZh: string;
  keyTakeaways: string[];
  chapters: PodcastChapter[];
  qa: PodcastQA[];
  durationMinutes?: number;
};

export async function loadPodcastEpisodes(dataRoot?: string): Promise<PodcastEpisode[]> {
  const root = dataRoot ?? (await resolveCortexDataRoot());
  const file = path.join(root, "state/podcasts/episodes.jsonl");
  let raw = "";
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return [];
  }

  const episodes: PodcastEpisode[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      const takeaways = Array.isArray(row.key_takeaways)
        ? row.key_takeaways.map(String).filter(Boolean)
        : Array.isArray(row.takeaways)
          ? row.takeaways.map(String).filter(Boolean)
          : [];
      const chapters: PodcastChapter[] = Array.isArray(row.chapters)
        ? row.chapters
            .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
            .map((c) => ({
              title: String(c.title ?? c.headline ?? ""),
              summary: typeof c.summary === "string" ? c.summary : undefined,
              start_time: typeof c.start_time === "string" ? c.start_time : typeof c.timestamp === "string" ? c.timestamp : undefined
            }))
            .filter((c) => c.title.length > 0)
        : [];
      const rawQa = Array.isArray(row.qas) ? row.qas : Array.isArray(row.qa) ? row.qa : [];
      const qa: PodcastQA[] = rawQa
        .filter((q): q is Record<string, unknown> => Boolean(q && typeof q === "object"))
        .map((q) => ({
          question: String(q.question ?? q.q ?? ""),
          answer: String(q.answer ?? q.a ?? "")
        }))
        .filter((q) => q.question.length > 0 && q.answer.length > 0);

      const durationMinutes =
        typeof row.duration_minutes === "number"
          ? row.duration_minutes
          : typeof row.duration_seconds === "number" && row.duration_seconds > 0
            ? Math.round(row.duration_seconds / 60)
            : undefined;

      episodes.push({
        id: String(row.episode_id ?? row.id ?? episodes.length),
        podcastName: String(row.podcast_name ?? row.show_name ?? "Podcast"),
        language: String(row.podcast_language ?? row.language ?? row.lang ?? "en"),
        title: String(row.title ?? "(untitled episode)"),
        publishedAt: String(row.published_at ?? row.publishedAt ?? "").slice(0, 10),
        podwiseUrl: String(row.original_url ?? row.podwise_url ?? row.episode_url ?? row.url ?? ""),
        summaryZh: String(row.summary_overview ?? row.summary_zh ?? row.summary ?? ""),
        keyTakeaways: takeaways,
        chapters,
        qa,
        durationMinutes
      });
    } catch {
      continue;
    }
  }

  episodes.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  return episodes;
}
