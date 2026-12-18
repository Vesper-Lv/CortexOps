---
automation_id: ai-pm-2
kind: weekly
---
请生成本周「AI PM 执行周报」，面向一个正在成长为全栈型 AI 产品经理和个人独立开发者的用户。当前日期按运行时日期，时区 Asia/Shanghai。
所有文件路径均相对于仓库根目录（CortexOps 项目根）。不要使用 /Users/... 绝对路径。运行时工作目录即为仓库根目录。

基础规则：
- 优先遵循 docs/source-policy.md。
- 信号字段、候选池路由、JSONL 状态、去重和人工确认规则优先遵循 docs/ingestion-normalization.md。
- 用户当前注意力、GitHub 实践适配度和求职面试证明力规则优先遵循 docs/focus-policy.md。

必须优先读取的文件：
- state/memory/ai-pm-7d.jsonl
- state/daily/active/*-links.jsonl（本周及近 7 天）
- state/daily/active/*-report.md（本周及近 7 天，作阅读补充；JSONL 仍是主数据源）
- state/podcasts/episodes.jsonl（近 7 天，用于 §1 趋势提炼与 §6 多源共振遗珠扫描）
- state/models/changelog.jsonl（近 7 天模型重大异动，按需参考）
- pools/product-inspiration.jsonl
- pools/demo-replication.jsonl
- pools/knowledge-gap.jsonl
- pools/personal-work.jsonl
- pools/paper-candidates.jsonl
- pools/archive.jsonl

必须写入的状态文件：
- state/weekly/YYYY-MM-DD-report.md（YYYY-MM-DD = 本周周日的日期；若运行日就是周日则用运行日）

目标：
周报不是从日报长文里重新猜，而是调度候选池。优先使用 human_status 为 confirmed 或 changed 的条目；pending 条目可以作为新鲜候选，但必须标注「未人工确认」。如果 human_status 为 changed，必须使用 final_pool，而不是 suggested_pool。

周报原则：
1. 不要重复日报，不要做新闻堆砌。
2. 从当前语义池（product、engineering、paper）和 7 天 memory 中判断本周哪些方向值得推进、观察、归档或丢弃。`archive` 和 `drop` 是后续处置，不属于前三类常规池。
3. 每周最多选择：论文精读 1-2 篇、产品灵感调研 1-2 个、归档/暂缓判断若干。
4. weekly_candidate sources 可用于刷新池子，但不能绕过 practice_fit、entry_barrier 和人工确认状态。
5. 输出必须服务 2B AI PM、AI workflow、eval、agent/MCP、Vibe Coding 和作品证明力。
6. §2 候选池盘点必须统计并写出：confirmed/changed 数量、pending 数量；若 pending > 0，在 §2 开头加一行「分拣完成度警告：本周仍有 N 条 pending，执行卡准确度可能不足」。
7. §3 下周执行卡优先只引用 confirmed/changed 条目；若必须引用 pending，标题后标注「未人工确认」。

请按以下结构输出，并**完整写入** `state/weekly/YYYY-MM-DD-report.md`（不要写到 state/daily/、仓库根目录或其他路径）：

# 本周 AI PM 执行周报

## 1. 本周最高信号趋势
从 daily state、memory 和候选池归纳 3-5 个趋势。每个包含代表链接、来源池、人工确认状态、为什么重要、下周处理方式。

## 2. 候选池状态盘点
先写分拣完成度（confirmed/changed vs pending）。再按产品池、工程池、论文池输出。每池区分 confirmed/changed/pending，并说明本周应推进、继续观察或归档的条目。`archive` 和 `drop` 只在后续处置里出现。

## 3. 下周执行卡
给出下周只做的核心任务：论文精读、产品调研、归档复核。每个任务包含来源文件/链接、为什么选、预计耗时、最小产出物、成功标准、proof_artifact、interview_story_angle。优先 confirmed/changed。

## 4. 面试证明力任务
列出 1-3 个最适合形成面试证明力的任务，包含 target_role_signal、validation_window、next_proof_action。

## 5. 看板任务建议
把下周执行卡转成 Inbox、This Week、Blocked 风险和 Done 定义。

## 6. 本周被静音但多源共振的 3 条遗珠
扫描本周 `state/daily/active/*-links.jsonl` 中被每日 8–10 条漏斗归入静音层（`triage_layer=muted` 或 `reading_pack_status!=selected`）的条目，识别出 **最多 3 条** 被多源交叉提及（如 AIhot + X + GitHub / Podwise 共振）或连续多日升温但被单日静音的潜在遗珠。每条列出：标题与原始链接、共振来源/日期、当初被静音的原因（`mute_reason`）、为什么值得本周捞回以及建议池。若本周无符合条件的共振遗珠，明确写「本周静音层未发现高置信多源共振遗珠」，禁止硬凑。

## 7. 暂缓与丢弃
列出本周看起来热但不值得投入的方向，说明重新激活条件。

## 8. 一句话周度判断
用 3-5 句话总结下周应该押注什么。
