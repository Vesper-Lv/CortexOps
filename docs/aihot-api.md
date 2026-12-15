# AIhot API — CortexOps collection contract

Production endpoint: https://aihot.news/api/v1. The legacy /api/public paths and aihot.virxact.com are retired. Following a 301 to the same obsolete path does not migrate the contract.

## Live and historical acquisition

- Live: GET /api/v1/items?mode=selected&window=24h&limit=50 with compression; page via page.nextCursor while page.hasMore.
- Historical: GET /api/v1/dailies/{YYYY-MM-DD}, using its published Shanghai report window. Extract report.sections[].items, highlights and flashes, deduplicating by stable item ID. This is a historical_digest reconstruction, not the full historical selected set.
- Original upstream JSON is retained byte-for-byte in YYYY-MM-DD-aihot-raw.json. The derived YYYY-MM-DD-aihot-items.json has a normalized items array for generation.
- Legacy raw items remain readable. Derived data is regenerated from validated raw without refetching it.
- An empty historical digest may be reconstructed from one complete current selected-set bootstrap, filtered by the upstream digest window (publishedAt first, disclosed discoveredAt fallback). Keep the original pages, complete receipt and hashes; reuse the bootstrap across dates. Mark historical_snapshot_reconstruction and actual fetched time. This does not establish the exact set selected at the historical time.
- No raw selection snapshot or current repo metrics may be relabeled as an exact historical snapshot.

## Normalized item mapping

| Upstream | Normalized | Final link |
|---|---|---|
| id | id | aihot_id |
| summary, unchanged | summary | aihot_summary and display_summary, verbatim |
| links.original (legacy url) | url | original_url |
| links.aihot (legacy permalink) | source_url | source_url |
| source.name (legacy source string) | source | source_name |
| publishedAt, when supplied | publishedAt | published_at; null when unknown |

Never invent publication timestamps, summaries, missing IDs, or user actions. Codex judgments belong in codex_summary/reason, not the source summary.

## Readiness and HTTP

A curl exit status of zero means only that transport completed. Redirects, HTML and invalid JSON are not ready. Validate each HTTPS redirect against the configured trusted host (max three hops). 304 requires validated cache for the exact request URL. Permanent contract/auth errors require intervention; 429 and temporary errors retain next retry time and respect Retry-After. Enable compression, retain ETag/cache metadata, and avoid repeated unconditional requests.

AIhot is required for a report. GitHub/arXiv may be missing for an interim report; disclose them and keep explicit repair state. ready_for_report and all_sources_complete are distinct. A historical digest summary remains attributed to AIhot, with recovery provenance disclosed.

Official contract: https://aihot.news/openapi-v1.json
Migration: https://aihot.news/agent?tab=api#legacy-api-migration
