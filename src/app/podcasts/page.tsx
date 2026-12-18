import { PodcastFeed } from "@/components/podcasts/podcast-feed";
import { loadPodcastEpisodes } from "@/server/services/podcasts";

export const dynamic = "force-dynamic";

export default async function PodcastsPage() {
  const episodes = await loadPodcastEpisodes();

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">
          Podwise Curated Stream
        </p>
        <h2 className="mt-2 text-3xl font-semibold text-foreground">Podcasts</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          15 档精选 AI / 商业化 / 科技播客的中文精华摘要、关键要点与章节 Q&amp;A（数据源：
          <code>state/podcasts/episodes.jsonl</code>）。
        </p>
      </div>
      <PodcastFeed episodes={episodes} />
    </section>
  );
}
