import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveCortexDataRoot } from "@/server/services/globalSearch";

export type ModelRecord = {
  id: string;
  vendor: string;
  name: string;
  context_length: number | null;
  input_usd_per_1m: number | null;
  output_usd_per_1m: number | null;
  input_cny_per_1m: number | null;
  output_cny_per_1m: number | null;
  source?: string;
};

export type ModelSnapshot = {
  fetched_at: string;
  fx_rate_usd_cny: number | null;
  fx_source?: string;
  total_models: number;
  vendors: string[];
  models: ModelRecord[];
};

export type ModelDiffEvent = {
  date: string;
  detected_at?: string;
  change_type: "new_model" | "price_drop" | "price_increase" | "context_upgrade" | string;
  vendor: string;
  model_id: string;
  model_name: string;
  summary: string;
  old_value?: unknown;
  new_value?: unknown;
};

export type ModelsMonitorData = {
  snapshot: ModelSnapshot | null;
  changelog: ModelDiffEvent[];
  recentDiffCount: number;
  cutoff14d: string;
};

export async function loadModelsMonitorData(dataRoot?: string): Promise<ModelsMonitorData> {
  const root = dataRoot ?? (await resolveCortexDataRoot());
  const snapshotPath = path.join(root, "state/models/snapshot.json");
  const changelogPath = path.join(root, "state/models/changelog.jsonl");

  let snapshot: ModelSnapshot | null = null;
  try {
    const raw = JSON.parse(await readFile(snapshotPath, "utf8")) as Record<string, unknown>;
    const rawModels = Array.isArray(raw.models)
      ? raw.models
      : raw.models && typeof raw.models === "object"
        ? Object.values(raw.models as Record<string, unknown>)
        : [];
    const fxRate =
      typeof raw.fx_rate_usd_cny === "number"
        ? raw.fx_rate_usd_cny
        : typeof (raw.fx as Record<string, unknown> | undefined)?.usd_to_cny === "number"
          ? ((raw.fx as Record<string, unknown>).usd_to_cny as number)
          : null;

    const models: ModelRecord[] = rawModels
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
      .map((m) => {
        const pricing = m.pricing_per_1m && typeof m.pricing_per_1m === "object"
          ? (m.pricing_per_1m as Record<string, Record<string, unknown> | undefined>)
          : undefined;
        const inUsd =
          typeof pricing?.input?.usd === "number"
            ? pricing.input.usd
            : typeof m.input_usd_per_1m === "number"
              ? m.input_usd_per_1m
              : typeof m.prompt_usd_per_1m === "number"
                ? m.prompt_usd_per_1m
                : null;
        const outUsd =
          typeof pricing?.output?.usd === "number"
            ? pricing.output.usd
            : typeof m.output_usd_per_1m === "number"
              ? m.output_usd_per_1m
              : typeof m.completion_usd_per_1m === "number"
                ? m.completion_usd_per_1m
                : null;
        const inCny =
          typeof pricing?.input?.cny === "number"
            ? pricing.input.cny
            : typeof m.input_cny_per_1m === "number"
              ? m.input_cny_per_1m
              : inUsd != null && fxRate != null
                ? Number((inUsd * fxRate).toFixed(2))
                : null;
        const outCny =
          typeof pricing?.output?.cny === "number"
            ? pricing.output.cny
            : typeof m.output_cny_per_1m === "number"
              ? m.output_cny_per_1m
              : outUsd != null && fxRate != null
                ? Number((outUsd * fxRate).toFixed(2))
                : null;
        return {
          id: String(m.id ?? m.model_id ?? ""),
          vendor: String(m.provider_label ?? m.vendor ?? m.provider ?? "Unknown"),
          name: String(m.name ?? m.display_name ?? m.id ?? ""),
          context_length:
            typeof m.context_length === "number"
              ? m.context_length
              : typeof m.max_input_tokens === "number"
                ? m.max_input_tokens
                : null,
          input_usd_per_1m: inUsd,
          output_usd_per_1m: outUsd,
          input_cny_per_1m: inCny,
          output_cny_per_1m: outCny,
          source: typeof m.source === "string" ? m.source : undefined
        };
      })
      .filter((m) => m.id.length > 0);

    const vendors = [...new Set(models.map((m) => m.vendor))].sort();
    snapshot = {
      fetched_at: String(raw.synced_at ?? raw.fetched_at ?? raw.updated_at ?? ""),
      fx_rate_usd_cny: fxRate,
      fx_source: typeof (raw.fx as Record<string, unknown> | undefined)?.source === "string" ? String((raw.fx as Record<string, unknown>).source) : undefined,
      total_models: models.length,
      vendors,
      models
    };
  } catch {
    snapshot = null;
  }

  const changelog: ModelDiffEvent[] = [];
  try {
    const rawLog = await readFile(changelogPath, "utf8");
    for (const line of rawLog.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as Record<string, unknown>;
        changelog.push({
          date: String(entry.date ?? String(entry.detected_at ?? "").slice(0, 10)),
          detected_at: typeof entry.detected_at === "string" ? entry.detected_at : undefined,
          change_type: String(entry.change_type ?? entry.type ?? "update"),
          vendor: String(entry.vendor ?? ""),
          model_id: String(entry.model_id ?? entry.id ?? ""),
          model_name: String(entry.model_name ?? entry.name ?? entry.model_id ?? ""),
          summary: String(entry.summary ?? entry.description ?? ""),
          old_value: entry.old_value,
          new_value: entry.new_value
        });
      } catch {
        continue;
      }
    }
  } catch {
    // missing changelog is valid on fresh install
  }

  changelog.sort((a, b) => (b.detected_at ?? b.date).localeCompare(a.detected_at ?? a.date));
  const cutoff14d = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const recentDiffCount = changelog.filter((c) => c.date >= cutoff14d).length;

  return { snapshot, changelog, recentDiffCount, cutoff14d };
}
