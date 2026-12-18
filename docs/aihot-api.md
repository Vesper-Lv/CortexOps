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

A curl exit status of zero means only that transport completed. API replies must satisfy the JSON contract. Redirects, HTML and invalid JSON are not ready API responses. Validate each HTTPS redirect against the configured trusted host (max three hops). 304 requires validated cache for the exact request URL. Permanent contract/auth errors require intervention; 429 and temporary errors retain next retry time and respect Retry-After. Enable compression, retain ETag/cache metadata, and avoid repeated unconditional requests.

AIhot is required for a report. GitHub/arXiv may be missing for an interim report; disclose them and keep explicit repair state. ready_for_report and all_sources_complete are distinct. A historical digest summary remains attributed to AIhot, with recovery provenance disclosed.

Official contract: https://aihot.news/openapi-v1.json
Migration: https://aihot.news/agent?tab=api#legacy-api-migration


## Pending records and metadata receipts

Historical sections, highlights and flashes with an actual ID, title and original
link stay in the normalized items array even when summary is missing. The
normalized summary is empty and `metadata_status=pending`; `pending_items`
discloses those IDs. They remain visible to generation and Web.

Reuse the validated complete local `aihot-selected-bootstrap.json` and its page
receipts for exact-ID, matching-original-URL metadata enrichment. Attribute a
recovered summary to current selected metadata and retain its actual cached
fetch/as-of timestamps. The original dated raw bytes remain unchanged. The
published v1 contract provides no per-item metadata route for these historical
records. An unmatched item keeps its concrete pending/unavailable state.
The optional metadata cache is consumed only for missing-summary enrichment.
Invalid cache bodies or receipts become explicit unavailable metadata, and
previously enriched summaries return to pending until their receipts validate.
Collected records retain their title, original link and raw provenance.

The separate original-content check may accept useful article HTML. Its public
HTTPS destination policy leaves the API host allowlist unchanged. A readable
AIhot permalink remains discovery evidence. It cannot verify an original article.
