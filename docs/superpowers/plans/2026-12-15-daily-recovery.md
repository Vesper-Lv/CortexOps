# CortexOps 14-Day Daily Recovery Implementation Plan

> For agentic workers: use executing-plans / subagent-driven-development with TDD and review checkpoints.

**Goal:** Repair daily execution, reuse valid source files, recover ONLY 2026-11-30 through 2026-12-13, publish and import all 14 dates, and expose recovery/model approval and truthful usage tracking.
**Architecture:** Python standard-library source validation/HTTP and a persistent date-job worker behind existing shell entrypoints; file contract to Next.js monitoring. Isolated generation and versioned publishing protect data and human decisions.
**Tech stack:** Existing Bash/Python, installed Codex CLI, Next.js/Prisma/SQLite; no new packages.

## Confirmed decisions (2026-12-15)
- First unify scripts; preserve validated raw bytes and fetch only missing/invalid sources; then generate and import.
- AIhot required; GitHub/arXiv optional for an interim report but missing sources remain visibly unfinished and retryable.
- Old AIhot API is retired: v1 with compressed requests, pagination and nested field adaptation; retain upstream responses.
- Redirects are NOT readiness: inspect HTTPS/trusted host on EVERY hop (max 3); validate final 200 body. 304 requires exact verified cache. Permanent endpoint errors stop retries.
- Historical discovery is restricted to the inclusive 14-day range. Current live jobs retain priority. No 88-day enqueue.
- Effective daily model configuration is pinned and fingerprinted. Changes/runtime compatibility failures -> durable incident + Mac notice + System Health -> explicit version-bound approval -> read-only probe -> executable queue.
- Poll recovery every 15 minutes with launchd only after separate deployment approval; existing 09:00 daily schedule retained.
- Publish staged validated report/links with stable IDs, hashes/revision marker, old revision retained; protect human fields on import.
- Actual data root and code root may differ; allow explicit --data-root / --workbench-root flags for isolated execution.
- History uses existing valid raw first, historical AIhot dailies then snapshot as needed, dated arXiv/release evidence for missing supplements. Never relabel current raw as historic.
- 11/30-12/13 human events must be real: existing evidence can be backfilled with occurred_at, recorded_at, report_date and evidence; otherwise actual retrospective viewing/reading/confirmation/completion actions use current timestamps.
- Required scripts/tests may now be committed and pushed in PRs (overrides earlier local-only runner decision). Generated data/secrets/collaboration history remain local.
- Preserve both dirty checkouts. Backend branch based on source-layering-policy, UI branch based on web-workbench. Do not include unrelated WIP.
- No package, env-file, schema or deployment changes without separate 8-item approval card.

## Task 1: HTTP/source layer and unified entrypoints
- [ ] Test redirects, malformed data, valid zero-entry Atom, legacy+v1+historical input, cache identity, reuse hashes and fetch-only-missing.
- [ ] Implement sources + atomic manifests; migrate old script entrypoints to one shared path, retain supported flags.
- [ ] Run Python/shell tests, prompt check, structural search and independent logic review.

## Task 2: Job/runtime/generation/import lifecycle
- [ ] Persistent jobs, locks, backoff/control inbox, 14-day bounds, runtime fingerprint/approval/probe/notification.
- [ ] Isolated Codex staging with prior-seven-day-only memory, stable IDs, validation, revision publication, import acknowledgement.
- [ ] CLI inventory/backfill/recover/status/control; no silent model switching or output overwrite.
- [ ] Test idempotency, hold/approve/stale approval, failed generation, restart and publication.

## Task 3: Workbench monitoring and real actions
- [ ] Shared file contract, source/job cards + retry/pause/resume/model approval and history checklist.
- [ ] Guard import of incomplete revision; protect human priority as well as triage/read state.
- [ ] Durable truthful usage event ledger (no fabricated actions), separate report/action/recording times.
- [ ] Typecheck/lint/targeted tests and independent review; distinguish original checkout's pre-existing schema drift.

## Task 4: Real run and delivery
- [ ] Snapshot 14 dates and DB before writes. Inventory and three representative dates, then chronological 14-day recovery.
- [ ] Actual source/run/import evidence per date; preserve reused raw hashes; no complete claim with unresolved sources.
- [ ] Prepare launchd deployment diff and separate approval card.
- [ ] Commit focused changes, push linked backend/UI PRs, attach reviews, reconcile local collaboration ledger.

## File integration contract
- data root/state/daily/jobs/YYYY-MM-DD.json: schema_version=1, date, data_mode, sources, report, import, paused, updated_at.
- sources.<name>: status (ok/pending/retry_wait/blocked), item_count, path, sha256, error, attempts, next_retry_at.
- report: status (pending/running/published/waiting_model_confirmation/failed), revision, source_fingerprint, generated_at, links_sha256, report_sha256.
- import: status (pending/ok/failed), imported_at, error.
- data root/state/daily/runtime.json: active/candidate configuration, fingerprints, status, incident/message, notified_at.
- data root/state/daily/control/*.json: schema_version=1, id, action (retry/pause/resume/model_approve), date, target; model approval also fingerprint and choice (candidate/previous/pause).
- Web writes control requests only, validates dates/actions/known jobs; worker exclusively mutates jobs. Legacy dates without a job publication marker remain importable.
- data root/state/usage/events.jsonl: event_id, action, report_date, entity_type/entity_id, occurred_at, recorded_at, origin (observed/historical_backfill), evidence. No automatic human-state advancement.

