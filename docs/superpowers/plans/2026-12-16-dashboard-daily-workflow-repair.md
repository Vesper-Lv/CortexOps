# Dashboard Daily Workflow Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task after the product proposal below is confirmed. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the Dashboard workflow in which AI proposes the daily reading and engineering practice choices, the user can add, remove or replace choices, and explicit confirmation leads to real work and feedback.

**Architecture:** Keep the daily runner responsible for evidence-based signal judgments and the Web workbench responsible for the user's decisions. Restore engineering-pool practice recommendations from the newer committed design rather than generating report section 4. Dashboard and Inbox share draft and confirmation services; importing a new AI revision must preserve human decisions.

**Tech Stack:** Existing Python runner, Codex App CLI 0.177.4 / GPT-6.1 Sol / ChatGPT login, Next.js, React, TypeScript, Prisma/SQLite and Vitest. No new dependencies.

## Freeze Decision — 2026-12-18

The user closed this implementation scope at the current code and test baseline. Historical generation and Web imports for2026-12-06 through2026-12-13 are cancelled for this round. All14 historical jobs are paused to preserve the prepared raw and evidence files. The six completed evidence-backed revisions and664 current historical Web rows form the delivered data checkpoint. The remaining45 prepared rows are an explicitly deferred visibility gap. The new CLI version request is closed for this task. Reactivation requires a new user instruction.

Backend runtime code d04133a and frontend2536696 are the frozen implementation baseline, with139 backend and190 frontend passing tests. Documentation and PR metadata record the freeze without implementation changes.

## Global Constraints

- Status: frozen by user decision on2026-12-18 after approved execution on2026-12-17. The user confirmed execution after checking consistency with pending-record visibility and historical verification timestamps.
- Preserve all existing dirty files in both original repositories. Inspect branch, remote and status before execution; use an isolated `codex/` worktree under `/Users/jiexinlv/.codex/worktrees` for new implementation.
- The historical recovery scope remains exactly `2026-11-30` through `2026-12-13`, inclusive. Do not expand to 88 days or refetch valid raw files.
- Keep the approved CLI, model, login and schedule. This repair does not require a model or API switch.
- Dashboard practices come from the canonical engineering pool, not `DailyReport.practicesJson` or report section 4. Historical Library compatibility remains.
- AI proposals and human decisions must remain distinguishable. AI selection, page rendering, draft editing, explicit confirmation, reading and task completion are different events.
- An AI recommendation may be empty when evidence is insufficient. The manual adjustment entry remains available in that state; never fill a quota by fabricating evidence.
- Confirmed clarification (2026-12-17): collected historical records must be inspectable in Web even before verification or recommendation. Show pending metadata/verification explicitly; neither an empty reading pack nor a missing summary justifies making an otherwise identifiable collected record invisible.
- A user may remove any unsubmitted recommendation. Confidence affects recommendation and explanation, not the user's permission to edit.
- Reuse existing review, task and audit services where their semantics fit. Do not overload classification confirmation to mean read completion or overload legacy practice indexes to mean candidate identity.
- No dependency, environment, database schema, authentication or deployment changes are authorized by this proposal. If persistence requires one, present a separate AGENTS.md approval card before editing the affected configuration or schema.
- Each implementation phase requires mechanical checks, structural searches and logic review. Production browsing checks remain read-only; interaction tests use an isolated database.

## Confirmed Intent And Verified Diagnosis

The user's confirmed intent is automatic selection under rules with human addition/removal before final submission. `docs/workbench-design.md` defines Today as the place to read, add, choose and confirm daily work. The newer frontend plan `2026-07-19-daily-practice-pool-semantics.md` explicitly replaces report-generated practices with engineering-pool recommendations.

Verified on `2026-12-16`:

1. The preview at `http://127.0.0.1:3014/dashboard/today` reads the older report-practice contract. It displays the obsolete section-4 format message. The original frontend already contains committed engineering ranking and a matching picker.
2. The 12/16 report has 52 signal rows, zero AI-selected rows and zero candidate rows. Sixteen rows are P2 and 36 have archive priority. The report explicitly says original websites were not verified.
3. The generator forbids model network access and passes source facts without original-link verification evidence. Existing policy therefore produces systematic downgrading. Frontend buttons alone will not restore evidence-based AI recommendations.
4. `getRemainingLinks()` hides P2/archive rows; the supplement panel accepts only explicit candidates. The preview reading cards have no general removal action. All three conditions eliminate the adjustment workflow for this report.
5. The engineering pool is not empty: 59 rows have high/medium practice fit before the content-type eligibility filter. The preview is disconnected from that source.

The prior recovery acceptance proved generation, publication, import and preservation. It did not prove that Today supported the intended user workflow. The 14 reports' existence must not be reported as completion of this product acceptance.

## Proposed Product Contract

| Surface | Responsibility | User outcome |
| --- | --- | --- |
| Dashboard / Today | Daily summary, AI reading proposal, engineering practice choices, human adjustments, explicit confirmation and active tasks | Decide what to read and do without leaving the daily workflow |
| Inbox | Full inventory, uncertain evidence, detailed classification and batch processing | Inspect and resolve exceptions or reorganize the larger collection |
| Library | Historical content, decisions, tasks and artifacts | Trace what was collected, chosen and produced |

The proposed Today sequence is:

```text
Read the five-part summary
-> inspect AI's reading proposal and its reasons
-> add / remove / replace items on Today
-> explicitly confirm the reviewed items
-> inspect up to three eligible engineering practice recommendations
-> replace or skip a recommendation before confirming one practice
-> explicitly create or open the associated task
-> record actual reading, feedback and task progress through real actions
```

Retain separate reading-review confirmation and practice confirmation in the first repair, reusing existing semantics. A new all-in-one "daily plan" entity and universal submit button are not required to repair the current regression.

Reading controls:

- Separate collection/display, source verification, AI selection and human confirmation. Background retrieval and content extraction may supply verification evidence; opening a visual browser for every item is not required. Link reachability alone does not establish content suitability or factual truth.
- Always display an "Add reading item" entry, including when AI selected zero items.
- Make every unsubmitted reading card removable. Removal means removal from the reading plan; it does not mean deleting source data or marking it dropped.
- Provide a searchable, compact list of the day's remaining items inside Today. P2 and non-selected items remain accessible; an explicit user override keeps the original AI rationale and evidence warning.
- Show AI recommendation, current user draft and final confirmation distinctly. A draft survives refresh, but it is not recorded as an explicit confirmation or completed reading.
- Confirm only the displayed, reviewed scope. Do not call a date-wide "finalize all" operation that silently confirms hidden rows.
- Show the reading-time budget using available evidence; do not invent durations merely to label the pack as 30 minutes.

Practice controls:

- Rank engineering-pool candidates under the existing eligibility rules and show up to three with plain-language reasons.
- Allow replacement from the eligible engineering list and allow skipping. Do not force three items if fewer qualify.
- Keep practice selection separate from task creation until the user confirms. Show and reopen the persisted associated task after confirmation; refreshing must not reset to a false "not selected" state.
- A pre-existing task is reused or shown explicitly. Repeated confirmation must not create duplicates. Candidate classification prerequisites must be visible and handled on Today rather than failing with an unexplained backend error.

Historical mode must display "reviewing historical content now". It must not pretend that a newly calculated recommendation or current user action occurred in November/December's original content day.

## File Map And Baseline

Backend implementation root: an isolated checkout derived from the reviewed recovery branch, currently `/private/tmp/cortexops-daily-recovery`.

- `scripts/lib/daily_sources.py`: reusable source HTTP/cache/validation mechanisms; preserve existing source-API redirect boundaries.
- `scripts/lib/daily_generation.py`: assemble verified facts and feed evidence to model judgments; maintain provenance and isolated generation.
- `scripts/lib/daily_jobs.py`: checkpoint recovery of affected evidence/annotations without refetching successful sources.
- `tests/test_daily_sources.py`, `tests/test_daily_generation.py`, `tests/test_daily_jobs.py`: evidence, downgrade, retry, revision and preservation regressions.
- `docs/source-policy.md`, `docs/ingestion-normalization.md`, `docs/cortexops-data-contract.md`: define what the selection evidence means before changing runtime behavior.

Frontend implementation root: an isolated checkout that reconciles the reviewed recovery work with the newer committed engineering-pool semantics. Do not merge the original frontend's dirty behavior/schema work wholesale.

- `src/server/services/poolRanking.ts`, `src/shared/poolOptions.ts`: engineering eligibility, ranking and legacy-name compatibility.
- `src/server/services/dailyView.ts`: full daily adjustment choices, AI proposal and effective human state.
- `src/server/services/review.ts`, `src/server/actions/reviewActions.ts`: draft persistence and bounded explicit confirmation.
- `src/server/actions/dailySessionActions.ts`: remove the Dashboard's dependency on obsolete report practice controls; retain historical callers if still used.
- `src/server/services/tasks.ts`, `src/server/actions/taskActions.ts`: explicit candidate-to-task confirmation, reuse and reload.
- `src/app/dashboard/today/page.tsx`: connect the current sources and keep controls available in empty states.
- `src/components/dashboard/reading-pack.tsx`, `remaining-links.tsx`, `candidate-supplement-panel.tsx`: reading adjustments without leaving Today; remove obsolete panel only after checking its remaining callers.
- `src/components/dashboard/practice-picker.tsx`: engineering choices, replacement, confirmation and persisted task status.
- `src/server/__tests__/dailyView.test.ts`, `review.test.ts`, `tasks.test.ts`, `poolRanking.test.ts`: focused regressions using existing Vitest infrastructure.
- `src/server/importers/__tests__/runImport.test.ts`: preserve drafts and confirmed human state when importing a new AI revision.

## Task 1: Reconcile Contracts Before Implementation

- [x] Confirm the proposed page responsibilities, separate confirmations and historical-review wording with the user; record confirmed choices in the durable ledger.
- [x] Record the exact frontend commits that introduced engineering practice ranking and pool normalization. Compare their owned files with the recovery branch and original dirty files. Port only the necessary committed semantics.
- [x] Run the existing frontend `npm run typecheck`, `npm test` and `npm run lint`; record the unchanged `summary-tooltip.tsx` lint baseline separately from new failures. Run backend `python3 -m unittest discover -s tests -p 'test_daily_*.py'` and `python3 scripts/check-prompts.py`.
- [x] Verify that existing `Signal` draft fields, `AuditLog` and `Task` links can preserve the proposed semantics. Produce the exact persistence contract before writing mutation code. If a schema change is necessary, stop that dependent step and present its separate approval card.
- [x] Commit only the confirmed contract and focused tests, leaving user WIP untouched.

Deliverable: an agreed Today contract and a known baseline, with no report-section-4 dependency in the active design.

## Task 2: Supply Evidence For AI Selection

Consumes: verified raw sources and the approved source policy. Produces: source-bound verification/metadata evidence in staged facts, with actual fetch time and historical limitations.

- [x] Add failing source/generation fixtures for: usable verified content, unverified source, transport failure, login page, redirect loop and changed evidence hash. A valid fixture must permit policy-based selection; unavailable evidence must produce an explained downgrade rather than an invented verified state.
- [x] Define the original-content check separately from API validation. HTML can be valid article content; HTML is invalid where the source API contract requires JSON/Atom. HTTP 301 alone proves neither. Validate each destination before requesting it; do not broaden the existing API host allowlist to arbitrary article domains.
- [x] Collect only the missing evidence required for selection and the missing AIhot metadata already identified in `state/daily/recovery-collection-coverage-audit.json`. Preserve the 80 raw title/link records even if enrichment fails; retain their concrete pending/error outcomes.
- [ ] Deferred by the user Freeze decision for45 unimported records. Make those identifiable raw-only records visible in Web as pending metadata/verification, using actual source titles, links and raw provenance. Do not invent summaries or classify them as recommended to make them displayable. Include their counts in coverage and UI acceptance.
- [x] Attach receipts to trusted facts and keep model execution isolated. The model consumes actual evidence rather than claiming it visited websites. Record current verification time separately from historical publication date.
- [ ] Cancelled for the remaining8 dates by the user Freeze decision. Regenerate only affected outputs as new revisions and reimport using the existing recovery mechanism. Preserve prior revisions, manual judgments and valid raw bytes. Do not declare original historical membership or historical website availability recovered from a present-day probe.
- [x] Run focused tests, prompt validation and the phase logic review before enabling live recommendation regeneration.

Deliverable: usable evidence can lead to AI-selected reading items; missing evidence remains visible and recoverable. A nonempty pack is demonstrated on a controlled eligible fixture, not forced on every real day.

## Task 3: Restore Reading Adjustments And Bounded Confirmation

Consumes: daily signal rows and existing AI judgments. Produces: persistent draft changes, explicit reviewed-item confirmation and a visible adjustment list on Today.

- [x] Replace the current `getRemainingLinks` expectation that drops P2 with a regression covering selected, candidate, P2 and archive rows. The default compact list may rank strong candidates first, but all remaining non-deleted rows must be accessible from Today.
- [x] Add action/service tests for adding a non-selected P2 row, removing a selected high-confidence row, repeating the same set operation, rejecting an ID from another report date and preserving unrelated rows.
- [x] Use explicit desired state (`selected` or `not_selected`) for mutations rather than retry-sensitive toggling. Validate the full requested scope before writing; draft writes do not create reading-completed events, confirmations or Tasks.
- [x] Update reading and remaining-item components so the empty and nonempty pack both expose addition. Put removal on every draft card and show evidence limitations and the reason an item was initially excluded.
- [x] Add a clearly scoped confirmation action using the review service. Confirm only reviewed item IDs for the target date. Repeated submission must not duplicate confirmation audits or sync tasks.
- [x] Verify refresh and new-revision import retain drafts and confirmed fields while preserving the model's original recommendation evidence. Do not overwrite the entire `rawJson` with a human-edited rendering.
- [x] Run focused Vitest suites, typecheck and changed-file eslint; search the diff for empty catches, `as any` and stray `console.log`; complete logic review, then commit.

Deliverable: the 52-row/zero-selected scenario still permits a full add/remove/confirm flow on Today without a compulsory Inbox detour.

## Task 4: Restore Engineering Practice Selection

Consumes: canonical engineering candidates and existing task links. Produces: up to three eligible choices, replacement/skip controls and an explicitly confirmed, persisted task association.

- [x] Add a regression in `poolRanking.test.ts` for high/medium engineering candidates, paper exclusion, legacy pool aliases and fewer than three eligible results.
- [x] Connect Today to the newer engineering-pool ranking path. Do not change the report generator to reintroduce section 4, and do not use `DailyReport.practicesJson.length` as a practice-availability test.
- [x] Extend the picker with replacement from eligible candidates and skip before confirmation. Show user-facing eligibility/recommendation reasons; do not require interpreting raw enum names or rank coefficients.
- [x] Test that previewing/replacing a choice creates no Task. Confirmation performs the existing classification prerequisite visibly, creates or opens the candidate's task once, and reports errors without losing the choice.
- [x] Load confirmed state from persisted task/audit links on refresh rather than component-local `confirmedId`. Preserve historical task links; do not rewrite a candidate's original content date to manufacture a current recommendation record.
- [x] Run ranking/task tests, typecheck, changed-file eslint, structural searches and logic review, then commit.

Deliverable: a report with an empty legacy practice array can still show engineering recommendations and support a real confirmed task.

## Task 5: Accept The Actual Daily Workflow

- [x] Use a disposable SQLite copy with one eligible day and the zero-selected 12/16 scenario. Record initial counts for source rows, drafts, confirmation audits, Tasks and usage events.
- [x] Verify in the browser: summary -> AI proposal -> add -> remove -> replace practice -> refresh -> explicit confirmation -> associated task. Confirm that only explicit actions create their corresponding records.
- [x] Repeat confirmation and import the same/new AI revision. Require no duplicate tasks or events and no loss of user additions/removals, classification or progress.
- [x] Open one historical date in read-only mode. Verify content date, actual review time and recommendation/recovery provenance remain distinct. Do not mutate the user's real historical reports merely to pass UI acceptance.
- [x] Verify a missing-summary record is inspectable with a pending label, a verified but unselected record remains accessible, and an AI-selected record still awaits the user's explicit confirmation. Neither rendering nor model verification may create a human-read or human-confirmed event.
- [x] Verify the live preview contains the reconciled contract rather than the older report-practice baseline. Replace parser-format instructions in empty states with actionable product explanations.
- [x] Run the full required checks and review. Record remaining evidence gaps separately from UI readiness and report/import readiness.
- [x] Update the applicable draft PRs or create focused draft follow-ups according to branch ancestry; push and attach the actual PRs after checks pass. Sync the durable ledger with the product acceptance result.

Acceptance requires the user to be able to complete the daily decision workflow from Today. File existence, import counts and an empty rendered module do not satisfy it.

## Plan Review

- Product intent is preserved: AI proposes, human adjusts, explicit actions confirm.
- Newer engineering-pool semantics are preserved; obsolete report-generated practice output is not restored.
- The AI evidence gap and frontend interaction gap both have owned tasks.
- Historical collection scope, valid raw reuse, provenance and genuine behavior rules remain unchanged.
- No database schema or deployment approval is assumed from a product-flow discussion.

## Execution Evidence — 2026-12-18

- Backend code d04133a passes139 Python tests and prompt checks. Frontend2536696 passes190 tests, typecheck, changed-file ESLint and production webpack build. The unchanged full-eslint baseline remains summary-tooltip.tsx line51.
- Engineering semantics were traced to commits01e53ef,72f867f,88c0af6 and4e55e4c. No schema change was needed. Existing Signal draft fields, date-scoped typed AuditLog payloads and Task links preserve the confirmed contract.
- Isolated browser acceptance covers AI-selected and zero-selected reading adjustments, scoped confirmation, search, persistence, two-tab stale review, practice replacement/skip, explicit task creation, repeated confirmation, completed-task exclusion and readable errors through production Server Actions. The browser zero-selected historical fixture has38 rows. The52-row zero-selected12/16 case is covered in service/rendering regressions.
- Same and new revision imports preserve three browser-edited records and keep Task/AuditLog counts fixed. Production interaction tests use isolated copies. The initial baseline invocation inherited the shared database, with prior rows verified against snapshots before continuation.
- Source evidence covers709 date-associated records.68 missing summaries were recovered and12 remain pending.682 original pages are readable,6 have restricted redirects and21 have unavailable content. These gaps retain explicit outcomes.
- Evidence-backed report revisions and Web imports are accepted for2026-11-30 through2026-12-05,6 of14 dates. Remaining8 dates retain their original reports and prepared evidence. Actual12/17 and12/18 reports are generated/imported.
- App auto-update changed CLI0.177.4 to0.178.0-alpha.5 and runtime fingerprint85e2208698376e654f3663d5168bc3ea3a5fe79b6d9705ad2937fcfe2542e4f3. User was notified and explicit version confirmation requested. Activation and remaining generation await that reply and a successful read-only probe.

- Final delivery checkpoint. PR53 head e607ddb and PR54 head2536696 are pushed, updated, Draft and attached. Source visibility is still partial until remaining8 revisions import45 additional rows. Actual3014 SSR checks pass for12/18,11/30 and12/02. Task2 visibility and full regeneration remain open.

The prior waiting-for-approval execution checkpoints above remain historical records. The current Freeze decision closes those pending requests and stops this round of backfill.
