# AGENTS.md

## Session start (always)

For any meaningful coding or policy task, start from tracked sources of truth
that work after a public clone:

1. Read `README.md` for repo scope and the usage model.
2. Read `docs/architecture.md` for the four-layer architecture map, physical
   directory boundaries, and cross-layer guardrails.
3. Read `docs/change-protocol.md` before changing output contracts, signal
   schema, policy rules, or automation prompts.
4. Open the relevant policy docs (`docs/source-policy.md`,
   `docs/ingestion-normalization.md`, `docs/focus-policy.md`) and the affected
   `prompts/*.md` files for the task.
5. Run `python3 scripts/check-prompts.py` after prompt or runner edits.

Do not scan the whole repo by default when tracked docs already define the
change path.

## Optional local collaboration memory

If `docs/collaboration/index.md` exists on this machine, use it as lightweight
local memory (**light routing + strong retrospective**) before broad repo
search:

1. Open `docs/collaboration/index.md` and jump to the single matching module
   map under `docs/collaboration/areas/`.
2. Read only that module's `entry_files` first, then search within its
   `path_globs` as needed.
3. Read `docs/collaboration/decisions.md` when you need to confirm why an
   existing architectural trade-off was made (to avoid reverting intentional
   design decisions).
4. Read `docs/collaboration/history/*.md` only for revert, conflict, audit, or
   deep retrospective cases — never by default.

When present, `docs/collaboration/` is the canonical local ledger (keep it
local-only; do not push unless explicitly asked). Chat / Codex memory is
advisory only.
When adding HTTP/URL/DB access, reuse shared helpers (scripts/lib/http_transport.py) or src/server/services/ rather than copy-pasting or calling DB directly.

### Closure auto-trigger rule (收尾触发规则)

Whenever a medium/large feature or cross-layer change passes verification and
the user confirms completion (`完成` / `验收通过` / `准备合并`), if
`docs/collaboration/` is present, proactively evaluate whether the change meets
the closure threshold (cross-layer/cross-repo impact, new long-term trade-off,
or a non-trivial root-cause lesson):

1. While current context is fullest, draft a 1-page closure card following
   `docs/collaboration/history-batch-template.md`.
2. Check whether a new long-term design decision was made (or an older one
   superseded); if so, draft the matching `docs/collaboration/decisions.md`
   entry.
3. Present the draft for user confirmation (or write directly if the user says
   `验收通过，直接结案`), then save into `docs/collaboration/history/` (and
   `decisions.md` if applicable) and run
   `python3 scripts/check-collaboration-navigation.py`.

Skip closure cards for trivial single-file or wording-only tweaks.

If the collaboration folder is missing (e.g. a fresh public clone), continue
with the tracked docs above — do not fail or block on the missing folder.

## Workspace boundary

- Policy / prompts / automation / state / pools: this repo (`CortexOps`).
- Workbench UI / Prisma / importers: `/Users/jiexinlv/CortexOps-web-workbench`
  (see that repo's `AGENTS.md` and `docs/collaboration/areas/web-workbench.md`
  when available).

## Verification

```bash
python3 scripts/check-prompts.py
# When docs/collaboration/ is present:
python3 scripts/check-collaboration-navigation.py
```
