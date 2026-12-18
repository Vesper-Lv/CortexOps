# CortexOps backlog

Deferred and optional work items. **Not scheduled** unless explicitly picked up.

---

## PR-C — Cursor push ingest + webhook 一键化

| Field | Value |
|-------|--------|
| **ID** | PR-C |
| **Status** | **搁置（可选）** — 2026-07-09 |
| **Priority** | Low / optional |
| **Depends on** | PR-A ✅、PR-B ✅ |
| **Blocks** | Nothing — Codex daily path is complete without this |

### 目标

prefetch 成功后自动 `git push` ingest raw（manifest + aihot + arxiv + github）到 `codex/source-layering-policy`，再 POST Cursor Webhook，使 **Cursor 云端** 能读到 supplemental raw 并跑 Phase 0 verify。

### 计划交付物（未实现）

| 项 | 说明 |
|----|------|
| `scripts/cursor-push-ingest.sh` | `git add -f` ingest 文件 → commit → push → `cursor-trigger-daily.sh` |
| `daily-ingest-pipeline.sh` | 支持 `PUSH_INGEST=1` + `RUNNER=cursor` |
| 文档 | 更新 `docs/daily-orchestration-cursor-codex.md` |
| 可选 | 短命 ingest commit 策略、repo 体积说明 |

### 为何暂缓

- 当前主路径：**Codex + launchd**（`RUNNER=codex`）已满足日常日报需求。
- Cursor 云端 ingest 需 push raw 或改架构；增加 git 噪音与并发风险。
- Webhook 已有手动可行路径；自动化收益有限。

### 当前替代方案（手动）

```bash
cd ~/Documents/CortexOps
./scripts/codex-daily-prefetch.sh
DATE=$(TZ=Asia/Shanghai date +%Y-%m-%d)

git add -f state/daily/active/${DATE}-ingest-manifest.json \
           state/daily/active/${DATE}-aihot-raw.json \
           state/daily/active/${DATE}-arxiv-raw.xml \
           state/daily/active/${DATE}-github-raw.json
git commit -m "chore(ingest): daily prefetch ${DATE}"
git push origin codex/source-layering-policy

./scripts/cursor-trigger-daily.sh "$DATE"
```

或仅 Codex、不启用 Cursor：

```bash
RUNNER=codex ./scripts/daily-ingest-pipeline.sh
```

### 何时重新考虑

- 需要 **Mac 关机时 Cursor 云端仍稳定跑日报** 且不愿用 Cloud setup fetch。
- Webhook 稳定，且愿意接受每日 ingest commit 进主分支。
- 希望 `RUNNER=both` 全自动、零手动 push。

### 参考

- `docs/daily-orchestration-cursor-codex.md` — Cursor Webhook 与 git push 触发
- `docs/superpowers/plans/2026-07-07-unified-terminal-prefetch-automation.md` — Task 6（git push ingest）

---

## HARNESS-V2 — 自进化 Agent Harness 完整闭环（补齐最后 25%）

| Field | Value |
|-------|-------|
| **ID** | HARNESS-V2 |
| **Status** | **暂缓（待规划）** — 2026-12-19 |
| **Priority** | Medium / Post-Interview Roadmap |
| **Depends on** | PR #53 & PR #54 合并收口；SQLite 累积足够规模的人工终裁样本 |
| **Blocks** | Nothing — 当前 Governance-First 底座（前 75%）已满足日常运行与面试演示 |

### 目标

将 CortexOps 从当前「人驱动进化的治理型 Harness」升级为「**人审可控的自我进化 Agent Harness（Human-Approved Self-Evolving Harness）**」——在**不牺牲确定性门禁、防止 Policy Drift** 的前提下，完整补齐以下 4 大能力缺口。

> 注：本条目仅记录完整版问题定义与演进方向，**具体技术方案与实施计划待正式启动时再单独设计与评审**。

### 待解决的 4 大核心缺口（完整版）

1. **反馈闭环最后一公里未打通（Human Feedback → Policy Patch）**
   - **现状**：Workbench 已在 SQLite 中记录人工改权、改池（`final_pool` vs `suggested_pool`）、阅读行为、`AuditLog` 与 `preferenceWeight.ts`；但后端跑日报仍读取静态的 `docs/focus-policy.md` 与 `docs/source-policy.md`。
   - **缺口**：高频人工纠偏（例如多次将大厂常规模型更新降级）目前不会自动归纳为策略修订提案反哺后端。
   - **目标方向**：建立周期性进化提案机制（如 Weekly Evolution Proposal），自动聚合 `AuditLog` 中“AI 建议 ≠ 人工终裁”的高频模式，生成 `focus-policy.md` / `source-policy.md` 的 diff 提案，经**人工确认（Approve）**后生效，避免无监管策略漂移。

2. **有工程契约门禁，缺语义质量回归评测（Offline Replay Eval）**
   - **现状**：现有后端/前端单测、`check-prompts.py`、`check-pool-labels.py` 与双 SHA-256 守住了格式、契约与程序稳定性。
   - **缺口**：修改 Policy、Prompt 或切换底层模型时，缺乏自动化手段证明“新版选出的阅读包与分池质量确实未发生静默退化”。
   - **目标方向**：将历史经过人工确认的 `final_pool`、改权记录与真实阅读/转任务行为沉淀为 **Golden Dataset（离线回放评测集）**；在策略或模型变更前对历史 `raw` 数据离线重放，量化对比分池准确率、P0 召回率与 Token 成本，作为发布门禁。

3. **执行期缺少局部自修复循环（Runtime Reflect & Repair）**
   - **现状**：`daily-jobs.py` 当前为“确定性抓取 + 单次大模型生成 + 事后校验”，一旦局部校验失败（格式错误、链接异常或证据不足），通常暂停或整批重跑/人工介入。
   - **缺口**：缺少校验失败后的细粒度局部纠错能力。
   - **目标方向**：在保持日常流水线确定性主干的前提下，当 Verifier 捕获局部异常时，将精确错误反馈回灌给模型进行有上限（`max_retries` 熔断）的定向局部修复，降低人工介入频率。

4. **“踩坑 → 硬化为永久护栏”尚未形成自动沉淀工作流（Failure → Guardrail）**
   - **现状**：目前虽已多次通过人工复盘把线上问题硬化为规则（如 PR #48 多行 §4 约束、`0.142.5` CLI 故障后的 `runtime_fingerprint` 门禁），但仍高度依赖人工发起。
   - **缺口**：异常日志与人工修正记录缺少标准化的“自动提炼回归用例 / 校验规则提案”流程。
   - **目标方向**：将“线上异常 / 人工纠偏 → 提炼回归测试或 Linter 规则草案 → 跑通门禁 → 人工合入”沉淀为标准工作流，确保系统不在同一个坑里摔第二次。

### 为何暂缓

- **阶段优先级**：2026-12-31 前优先保障 PaperCortex Distiller 真实化改造、双项目 Demo 封版与面试演练，避免在 CortexOps 上陷入过度迭代。
- **数据前提**：离线回放评测与高频纠偏提案需要基于足够规模的真实人工终裁历史，先跑日常积累数据更有价值。
- **安全克制**：没有 Offline Replay Eval 兜底的自动进化容易引入 Policy Drift，应按完整架构一次性设计清楚再实施。

### 何时重新考虑

- PR #53（后端）与 PR #54（前端）已完成合并，系统切回主路径稳定运行；
- Workbench SQLite 已累积足够多真实人工审核与行为反馈数据（建议 ≥ 50–100 条已终裁信号）；
- 2026 年底面试冲刺收官后，作为 CortexOps 下一阶段核心演进立项，再编写正式设计方案与实施计划。

### 参考

- `docs/architecture.md` — 四层架构与改动红线
- `docs/change-protocol.md` — 跨层变更与验收协议
- `docs/daily-recovery-operations.md` — 运行时指纹、事务导入与回补验收证据

---

## 已完成（归档）

| ID | 摘要 | Merge |
|----|------|-------|
| PR #21 | Terminal prefetch + strict ingest | ✅ |
| PR-A / #26 | 禁止沙箱 curl supplemental | ✅ |
| PR-B / #28 | arXiv + GitHub raw prefetch | ✅ |
| PR #27 | `docs/codex-daily-runbook.md` | ✅ |
