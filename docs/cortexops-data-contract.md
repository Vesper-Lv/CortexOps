# CortexOps 数据契约

## 用途

这份文档是 `CortexOps` 与 `CortexOps-web-workbench` 之间的稳定接口。

以后无论在哪个项目里开新任务，agent 都应先读取本文件，再改日报导入、Dashboard、INBOX、Library 或数据路径相关逻辑。

## 项目边界

| 项目 | 职责 |
|------|------|
| `/Users/jiexinlv/CortexOps` | 数据管道、日报生成、memory、pools、自动化脚本 |
| `/Users/jiexinlv/CortexOps-web-workbench` | Web 工作台、Dashboard、INBOX、Library、导入和展示 |

前后端保持分开，通过文件契约连接，不把两个项目合并。

## 正式输入面

Web 端只扫描：

```text
/Users/jiexinlv/CortexOps/state/daily/active
```

成功日报写入该目录，即视为进入 web 数据输入面。

## 忽略路径

Web 端不得扫描：

```text
/Users/jiexinlv/CortexOps/state/daily/backups
```

`backups/` 只保存历史成品、A/B test 副本、失败现场、重跑产物和人工备份，不参与当前 web 导入或 memory 路由。

## 每日成功态文件

成功状态下，`active/` 应包含当天这些文件：

```text
YYYY-MM-DD-report.md
YYYY-MM-DD-links.jsonl
YYYY-MM-DD-aihot-raw.json
YYYY-MM-DD-arxiv-raw.xml
YYYY-MM-DD-github-raw.json
YYYY-MM-DD-ingest-manifest.json
YYYY-MM-DD-ingest-ready.signal
```

`YYYY-MM-DD-ingest-error.md` 和 `YYYY-MM-DD-ingest-error.json` 只代表失败现场。当天补跑成功后，应从 `active/` 清除，必要时移入 `backups/`。

## 时间边界

- `2026-07-18` 是当前 web 数据积累起点。
- `2026-07-18` 之前的成品日报只作为备份，不参与当前 web 导入。
- `2026-07-18-report-A.md` 属于 A/B test 产物，应放入备份。

## Web 导入规则

Web 端导入时：

1. 只读取 `active/` 下当天的 `*-links.jsonl` 和 `*-report.md`。
2. 日报与 links 成对存在表示文件可供校验；受管日期必须匹配已发布版本及 SHA-256，数据库导入成功回执才表示 Web 导入完成。
3. 不读取 `backups/`。
4. 不把 `ingest-error` 当成成功数据。
5. 周报和回溯优先读 Library，不依赖 Dashboard 历史残留。

## links.jsonl 核心字段

前端展示和交互至少应识别这些字段：

```text
id
date
title
original_url
source_url
source_origin
source_name
published_at
priority
reading_pack_status
suggested_pool
human_status
final_pool
duplicate_status
content_tags
read_reason
focus_direction
priority_rationale
pool_rationale
display_summary
```

`suggested_pool` 是 AI 建议，`final_pool` 才是人工确认后的最终去向。`human_status` 默认可能是 `pending`。

## 变更纪律

任何会影响前端导入或展示的数据变更，都必须同步更新两处文档：

```text
/Users/jiexinlv/CortexOps/docs/cortexops-data-contract.md
/Users/jiexinlv/CortexOps-web-workbench/docs/cortexops-data-contract.md
```

如果代码与本文冲突，以本文为目标契约，随后修正代码。


## 2026-12 daily recovery extension

Runtime jobs live in state/daily/jobs/YYYY-MM-DD.json (schema_version=1); model state is state/daily/runtime.json. Web controls are command files under state/daily/control/, consumed by the worker. Historical enqueue is restricted to 2026-11-30..2026-12-13 inclusive. Source readiness, report publication and Web import are separate states. AIhot is required; missing supplements remain explicit pending repairs.

The job's published revision and links/report SHA-256 values are committed last. Importers must skip a managed pair whose bytes do not match its published marker; older pairs without job metadata remain supported. Report and source JSON must preserve business date separately from generated/imported timestamps. Stable IDs protect repeated imports; human priority, reading state and final routing remain user-owned.

Original AIhot raw remains unmodified. A separate YYYY-MM-DD-aihot-items.json contains normalized items for generation. Isolated replay must not update live memory/pools. All historical-reconstruction and missing-source notes must remain visible in the UI by date.

Truthful usage ledger: state/usage/events.jsonl records event_id, action, report_date, entity_type/entity_id, occurred_at, recorded_at, origin (observed/historical_backfill), and evidence. Viewing is distinct from reading. Historical backfill requires evidence; present retrospective actions retain actual current action times. No generated human events.

Managed publication imports use one SQLite transaction per date for report and signals, and recheck the captured revision/hashes before commit. CLI receipt acknowledges that exact revision. Default imports and exports exclude managed pairs; human feedback stays in SQLite and is never written into a hash-protected published pair. Confirmations and task completions are read from existing AuditLog records; report view/read events use the append-only usage ledger. Existing legacy pool labels remain accepted alongside product/engineering/paper, without migrating user classifications.

## Per-publication runtime provenance

Every managed report revision records `report.provenance`: `runtime_fingerprint`, `model`, `provider`, `endpoint`, `cli_version`, and `code_sha256`. Markdown displays these versions; each links row carries `configuration_version`. The worker captures the actual active runtime once before generation, and publication still requires that same runtime. The code hash covers the actual generation/runtime/source/job modules and daily prompt/policies. Metadata enrichment of an already generated pair preserves old revisions, judgments, facts, stable IDs and original generated_at, then publishes a new revision and reimports it; it does not rerun the model or fabricate actions.

## v1.1 Upgrade Contract (Plan B Briefing, Shortlist Funnel, New Sources, Antigravity CLI)

### 1. Plan B 30-Second Briefing (Backward-Compatible with Legacy Five-Part)

- Starting in v1.1, daily reports use **Plan B (`## 1. 30 秒早报`)** with three exact bold keys:
  1. `**今日 3 件最值得知道的事**：`（具名 + 数字 + 为什么重要）
  2. `**商业化 / GTM 观察**：`
  3. `**值得试或需要警惕的 1–2 个点**：`
- Audit and system metadata (`报告日期`, `实际生成时间`, `模型`, `CLI 版本`, `配置版本`, `生成代码版本`, `ingest_mode=...`) are moved out of the main briefing flow into a collapsed `<details>` block (`## 4. 运行与审计元信息`) at the bottom of the report.
- Importers and UI MUST remain backward-compatible with legacy five-part reports (`行业信号` / `工程信号` / `研究信号` / `工作流信号` / `风险提示`).

### 2. Daily Shortlist Hard Cap (8–10 Items), Slimmed Card Copy & 16-Tag Weight Engine

- Each row in `YYYY-MM-DD-links.jsonl` may carry:
  - `triage_layer`: `"shortlist"` (when `reading_pack_status == "selected"`) or `"muted"` (all other rows, retained for search and weekly missed-gem recovery).
  - `mute_reason`: optional machine-readable string when muted (e.g. `not_selected`, `duplicate_7d`, `duplicate_suppressed`, `pending_metadata`, `unverified_content`, `shortlist_cap_overflow`).
- `reading_pack_status == "selected"` is hard-capped at `MAX_SHORTLIST = 10` per day (target 8–10). Overflow items are deterministically demoted to `reading_pack_status = "candidate"`, `triage_layer = "muted"`, `mute_reason = "shortlist_cap_overflow"`.
- **Slimmed Plan B Shortlist display**: Plan B renders ONLY `优先级理由` (`priority_rationale`, combining shortlist inclusion + P0 deep-read / P1 skim rationale) and `关注方向` (`focus_direction`, reading anchor). `pool_rationale` and `read_reason` are omitted from Plan B display and allowed to be `""` in JSONL (keys preserved for backward compatibility with legacy records/importers).
- **16 High-Discrimination `content_tags`**: converged to `business model`, `GTM`, `2B`, `consumer AI`, `agent`, `eval`, `Vibe Coding`, `AI coding`, `workflow`, `UX`, `multimodal`, `RAG`, `memory`, `infra`, `security`, `research` — serving as the backend `PreferenceWeight` engine and weekly/monthly clustering bucket (plus subtle grey pills that feed `Cmd+K` search).

### 3. Evidence Types (`original_web_probe` vs `source_api_evidence`)

- Standard web-probed sources (AIhot, GitHub, arXiv) continue using `daily_evidence.py` with `evidence_type = "original_web_probe"`.
- Native API sources behind login walls or structured API endpoints (e.g., Grok X `YYYY-MM-DD-grok-x-raw.json`, Podwise) use `evidence_type = "source_api_evidence"` with API-bound citations and timestamps; they are eligible for shortlist evaluation without scraping login-walled HTML.

### 4. New v1.1 State Directories & Raw 30d/1y Retention

- `state/daily/active/YYYY-MM-DD-grok-x-raw.json`: optional daily Grok X dual-track raw output (`skipped`/failure never blocks AIhot daily generation).
- `state/podcasts/episodes.jsonl`: independent Podwise podcast summary feed (15 curated shows; consumed by Workbench `/podcasts`).
- `state/models/snapshot.json` & `state/models/changelog.jsonl`: OpenRouter + LiteLLM model monitor snapshot (USD + CNY) and 4-category diff log (consumed by Workbench `/tools/models`).
- `state/daily/backups/raw-YYYY-MM/`: raw files (`*-aihot-raw.json`, `*-aihot-items.json`, `*-github-raw.json`, `*-arxiv-raw.xml`, `*-grok-x-raw.json`) older than 30 days are moved here and retained for 1 year before purge; `*-links.jsonl` and `*-report.md` are never moved. **ADR-001 remains strict**: Web importers NEVER scan `state/daily/backups/`; only an explicit user-triggered read-only global search opt-in may query `backups/raw-*`.

### 5. Antigravity CLI (`agy`) Runtime & Two-Tier Drift Gate

- Daily, weekly, paper-radar, and monthly automations default to **Antigravity CLI** (`provider = "antigravity"`, default binary `/opt/homebrew/bin/agy`, default model `gemini-4-neon-medium`, `AGY_CLI_DISABLE_AUTO_UPDATE=true`, `general.enableAutoUpdate = false`). Legacy `provider = "openai"` (`codex`) remains supported for backward compatibility.
- **Two-Tier Drift Gate**:
  1. **Routine CLI version/binary refresh** (`provider`, `endpoint`, `model`, and CLI binary `path` unchanged): automatically runs a read-only `READY` probe; if passed, updates `active` fingerprint with `approval.choice = "auto_approved_cli_update"` and proceeds without blocking. If the probe fails, halts and alerts (`waiting_model_confirmation`).
  2. **Substantive change** (`provider`, `endpoint`, `model`, or binary `path` changed): holds for explicit human approval before probing or generating (preserving ADR-007).

- Structured daily generation uses `--input-format stream-json --output-format stream-json --json-schema <path>` with one newline-terminated user NDJSON message. The final `event=result` unwraps `result`; a reported `init.model` must match the approved model. Legacy flat status JSON and response JSON remain supported.
- Judgment prompts below 140,000 UTF-8 bytes inline compact facts, seven-day history and full policies. Larger contexts keep policies inline and list all facts/history JSON chunks, each strictly below 38,000 bytes, for parallel `read_file` calls. Complete records and ordering are preserved. Oversized records or prompts fail before generation. Session permissions allow `read_file(*)` and deny `write_file(*)`, `command(*)`, `read_url(*)` and `mcp(*)`; instructions restrict reads to the listed isolated chunks. Temporary `facts.json` and `judgment-context.json` remain available for Codex compatibility and private failure evidence.
- Attempt diagnostics measure exact stdin bytes/hash and CLI calls. Reported usage fields are `input_tokens`, `output_tokens`, `thinking_tokens`, `cache_read_tokens` (legacy `cached_tokens` fallback) and `total_tokens`, with missing values null. `tool_calls` uses the result counter when supplied, otherwise counts tool `step_update` events in state `DONE`; absent step events remain null. Runtime model activation continues through the fingerprint-bound approval gate.
