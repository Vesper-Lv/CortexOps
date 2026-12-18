# CortexOps

CortexOps is the source-of-truth project for the AI PM information operating
system.

## Contents

- `AGENTS.md`: agent bootstrap; start at `docs/architecture.md` and `docs/change-protocol.md`; optional
  local collaboration retrieval via `docs/collaboration/index.md` when present
- `docs/architecture.md`: four-layer architecture map, physical directory boundaries, and change guardrails
- `docs/source-policy.md`: base execution policy for all automations
- `docs/ingestion-normalization.md`: rules for turning raw inputs into signal objects
- `docs/focus-policy.md`: user-controlled attention layer for future automation runs
- `docs/change-protocol.md`: change workflow for output contracts, schema, policy, automation bindings, and verification
- `docs/workbench-design.md`: product and UI design for the CortexOps workbench
- `prompts/`: canonical prompt files read by terminal Codex runners
- `automations/`: prompt runtime notes and verification checklist
- `state/`: machine-readable daily radar state and 7-day memory
- `pools/`: machine-readable candidate pools for product, engineering, and
  paper; archive/drop are terminal dispositions

## Purpose

This project exists to keep the automation system maintainable.
Instead of burying rules inside long prompts only, CortexOps keeps the core
source and evaluation logic in one place.

## Current automation set

- Daily AI PM radar
- Weekly AI PM execution review
- Weekly AI × cognitive science paper radar
- Monthly direction review

## Usage model

1. Start with `docs/change-protocol.md` for any meaningful change to report format, signal fields, policy rules, or automation behavior.
2. Define the target output contract before editing prompts.
3. Update `docs/ingestion-normalization.md` when changing signal schema, routing, or parsing rules.
4. Update `docs/source-policy.md` when changing system-wide value, priority, upgrade, or downgrade rules.
5. Update `docs/focus-policy.md` when changing the user's active attention preferences.
6. Then update the relevant automation prompt if prompt-level behavior must change.
7. Keep daily state in `state/` and candidate pools in `pools/` when a report
   needs to be reused by later automations.
8. Verify prompt specs before considering the change complete.
9. Do not recreate TOML automation snapshots; Markdown prompts are the runtime
   source.
10. Use weekly and monthly outputs to guide action, not just to summarize.
