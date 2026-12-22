# CortexOps 四层架构与改动边界地图

本文档是 CortexOps 的**极简架构索引与改动护栏**，用于在保持现有物理目录不变的前提下，帮开发者与 AI 代理快速定位“四层逻辑架构 ↔ 真实目录”，并守住系统稳定性红线。

> 职责边界：本文档提供全局四层地图与改动红线；详细数据字段以 `docs/cortexops-data-contract.md` 与 `docs/ingestion-normalization.md` 为准，详细变更流程以 `docs/change-protocol.md` 为准。

---

## 1. 双仓物理边界

物理目录遵循**运行时与技术栈边界**，前后端通过文件契约解耦，不强行合并，也不按抽象四层硬改目录名：

| 仓库 | 运行时与职责 | 核心边界 |
| :--- | :--- | :--- |
| `/Users/jiexinlv/CortexOps` | Policy-as-Code 策略文档、采集与编排脚本、提示词、状态/候选池 JSONL、定时任务 | 产出权威数据与受管日报对；不承担 Web UI 交互 |
| `/Users/jiexinlv/CortexOps-web-workbench` | Next.js Web 工作台、SQLite/Prisma 运行态库、导入/导出器、人工审核与任务流 | 消费 `state/daily/active`；人工反馈保存在 SQLite，不回写受哈希保护的已发布日报对 |

---

## 2. 四层架构 ↔ 物理目录映射

| 逻辑四层 | 核心职责与对象 | `CortexOps` 真实路径 | `CortexOps-web-workbench` 真实路径 |
| :--- | :--- | :--- | :--- |
| **1. 业务闭环层** | 外部信源抓取 → 日/周/月报生成 → Review Inbox 人工确认 → 候选池（`product` / `engineering` / `paper`，终态 `archive` / `drop`）→ 任务板 → 作品集产出。<br>核心原则：**判断先于存储**。 | 贯穿全系统的流程定义（不单设物理目录），见 `README.md`、`docs/workbench-design.md`、`docs/cortexops-ai-system-roadmap.md` | 业务流编排位于 `src/server/services/`（`review.ts`、`candidatePools.ts`、`candidateSync.ts`、`tasks.ts`、`artifacts.ts`、`works.ts` 等） |
| **2. 数据契约层** | 定义“唯一真相源”与跨仓接口。<br>核心对象：`Signal` / `Candidate` / `Task` / `Artifact` / `FocusRule`。 | 后端真相源：`state/daily/active/*`（`*-links.jsonl`、`*-report.md`、`*-ingest-manifest.json` 等）、`state/memory/ai-pm-7d.jsonl`、`pools/*.jsonl`、`config/`<br>契约文档：`docs/cortexops-data-contract.md`、`docs/ingestion-normalization.md`、`docs/daily-directory-rules.md` | 运行态库与共享类型：`prisma/schema.prisma`、`src/shared/schemas/signal.ts`、`src/shared/*`<br>边界读写：`src/server/importers/*`、`src/server/exporters/*` |
| **3. 执行与治理层** | 管价值、解析、注意力、变更与确定性门禁。<br>靠 SHA-256 校验、运行时指纹（`report.provenance`）与校验脚本保证稳定。 | Policy-as-Code：`docs/source-policy.md`、`docs/ingestion-normalization.md`、`docs/focus-policy.md`、`docs/change-protocol.md`<br>执行与定时：`prompts/*.md`（运行时唯一提示词源）、`scripts/`（`daily-ingest-pipeline.sh`、`codex-*-run.sh` 等）、`automations/`、`launchd/`<br>校验门禁：`scripts/check-prompts.py`、`scripts/check-pool-labels.py`、`scripts/verify-daily-ingest.py`、`scripts/check-collaboration-navigation.py`、`tests/` | 健康诊断与测试：`src/server/services/healthDiagnostics.ts`、`src/server/__tests__/*`、`src/server/importers/__tests__/*`、`src/server/exporters/__tests__/*` |
| **4. 交互展示层** | 面向人的 5 大工作区与只读报告视图。 | 只读报告视图：`outputs/`、`state/daily/active/*-report.md` | 5 大区页面：`src/app/dashboard/*`（Today 指挥台与周期视图）、`src/app/inbox/*`（审核与候选池/Memo）、`src/app/library/*`（报告与作品）、`src/app/works/*`（创意与思考）、`src/app/settings/*`（聚焦规则与系统健康）<br>组件与入口：`src/components/*`、`src/server/actions/*` |

---

## 3. 依赖方向与 5 条改动红线

允许的逻辑依赖方向：**交互展示层 → 业务流 / 执行与治理层 → 数据契约层**。严禁反向依赖或跨层写死规则。

1. **真相源唯一，严禁污染已发布产物**
   - `state/` 与 `pools/` JSONL 是后端真相源；Markdown 报告只是只读视图。
   - 用户在 Workbench 的人工审核、标签调整与任务记录只落在 SQLite，**绝不直接修改**受 SHA-256 保护的已发布日报对。
2. **契约先行，跨仓同步**
   - 任何新增/修改 `links.jsonl` 字段、候选池语义、目录结构或导入规则的改动，必须先更新 `docs/cortexops-data-contract.md`（并同步到 `CortexOps-web-workbench/docs/cortexops-data-contract.md`）与 `docs/ingestion-normalization.md`，并明确**老数据向后兼容策略**。
3. **禁止串层打补丁**
   - 改动“系统重视什么 / 如何筛选路由 / 如何生成报告”必须改 `docs/*-policy.md` 与 `prompts/*.md`，不能只在前端组件里硬编码兜底。
   - 改动纯 UI 布局或交互时，不得顺手改 Schema、Prompt 或后端采集脚本。
   - UI 页面（page.tsx）、布局（layout.tsx）与组件（src/components/*）禁止直接导入 @/server/db，所有数据库读写必须经由 src/server/services/ 调用（Server Actions 亦须经由 services/ 转发）。
4. **严守输入面与失败隔离**
   - Web 导入器只扫描 `state/daily/active/`，**绝不扫描** `state/daily/backups/`，也绝不把 `*-ingest-error.*` 当成成功数据导入。
   - 禁止重新生成旧 TOML 自动化快照；`prompts/*.md` 是终端运行器的唯一提示词真相源。
5. **改后必过自动化门禁**
   - 涉及 `prompts/*.md` 或运行脚本：`python3 scripts/check-prompts.py`
   - 涉及候选池标签或池状态：`python3 scripts/check-pool-labels.py`
   - 涉及本地协作索引（存在 `docs/collaboration/` 时）：`python3 scripts/check-collaboration-navigation.py`

---

## 4. 改动前检查：四层影响面交底单

在动手修改代码、Prompt 或 Schema 前，先明确本次改动的四层影响范围（与 `docs/change-protocol.md` 配合使用）：

```markdown
- 业务闭环层：[修改 / 只读 / 不涉及] — 涉及哪一步状态流转？
- 数据契约层：[修改 / 只读 / 不涉及] — 字段/Schema 是否变化？老数据如何兼容？是否需双仓同步契约？
- 执行与治理层：[修改 / 只读 / 不涉及] — 涉及哪些 policy / prompt / script？失败如何降级？
- 交互展示层：[修改 / 只读 / 不涉及] — 涉及 Workbench 哪个分区/组件？
- 精确文件清单：[列出新增/修改的文件及各自职责]
- 非目标与禁区：[明确本次不改动的模块]
- 验证命令与证据：[改完后要执行的脚本、测试或验收路径]
```

> 拆步原则：若单次改动同时跨越“数据契约层 + 执行与治理层 + 交互展示层”，优先按 **契约与校验 → 后端执行/策略 → 前端接入** 分阶段落地，每阶段单独验证。
