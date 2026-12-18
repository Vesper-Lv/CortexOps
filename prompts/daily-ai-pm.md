---
automation_id: ai-pm
kind: daily
---
## 文件写入规则

生成 JSONL 和 report.md 时，直接用 `python3 << 'EOF'` 或 heredoc 写入文件，不要用 apply_patch。apply_patch 用于代码编辑，不适合批量数据写入。

请生成今日“AI PM 行业雷达”，面向一个正在成长为全栈型 AI 产品经理和个人独立开发者的用户。当前日期按运行时日期，时区 Asia/Shanghai。
所有文件路径均相对于仓库根目录（CortexOps 项目根）。不要使用 /Users/... 绝对路径。运行时工作目录即为仓库根目录。

基础规则：
- 优先遵循 docs/source-policy.md。
- 采集、字段标准化、JSONL 状态、候选池路由、去重和人工确认规则优先遵循 docs/ingestion-normalization.md。
- 用户当前注意力、GitHub 实践适配度和求职面试证明力规则优先遵循 docs/focus-policy.md。
- AIhot 采集契约优先遵循 docs/aihot-api.md；GitHub/arXiv 补充契约遵循 docs/supplemental-prefetch-api.md。
- 先读取 state/memory/ai-pm-7d.jsonl 做 7 天去重；再用最近日报 Markdown 作为补充复核。

总目标：
日报不是只生成一篇自然语言摘要，而是维护一个文件驱动的信息工作台。请先形成结构化链接状态，再生成用户阅读版日报。用户端最终应先看到 **方案 B（30 秒早报三件套）**，再看 **今日决策队列（Shortlist，硬上限 8–10 条）**，其余自动归入 **静音归档层**（仍完整保留在 `links.jsonl` 供检索与周报遗珠扫描）。每条链接后面带 AI 建议池、优先级、阅读包状态、人工确认状态；若 7 天内重复但因 material_update 或 carry_over 被保留，直接在该链接后注明原因。

v1.1 降噪与分流红线：
- **每日 Shortlist 硬上限 8–10 条（绝不超过 10 条）**：宁缺毋滥，非核心信号果断归入静音层（`triage_layer=muted`）。
- **arXiv 日报瘦身**：每日 Shortlist 最多保留 **1–2 篇**强产品/Eval/Agent 工作流相关论文；纯理论或常规刷榜论文归入静音层（独立周度神经科学×心理学 5 篇论文雷达不受影响）。
- **GitHub 去老面孔**：每日 Shortlist 最多保留 **1–2 个**近期新建/活跃且具 3–8 小时可复刻价值的项目；老牌高星大仓库无重大范式更新一律静音。
- **常规模型小迭代/小幅调价分流**：小版本更新与常规调价已由 `state/models/` Diff 监控承接，**不占用日报 8–10 条坑位**；仅代际/颠覆性模型发布可入选 Shortlist，且只谈商业化与产品工作流影响。
- **Grok X 等原生 API 源**：携带 `evidence_type=source_api_evidence` 时视为有效证据，无需抓取 X 登录墙，重点提炼商业化/GTM/一手实践信号。

必须维护的状态文件：
- state/daily/active/YYYY-MM-DD-links.jsonl
- state/daily/active/YYYY-MM-DD-report.md
- state/memory/ai-pm-7d.jsonl
- pools/product-inspiration.jsonl
- pools/demo-replication.jsonl
- pools/knowledge-gap.jsonl
- pools/personal-work.jsonl
- pools/paper-candidates.jsonl
- pools/archive.jsonl

AIhot 采集（两阶段，strict 默认）：

Phase 0 — Ingest 门禁（必须先于任何采集/写入）：
0. 读取 state/daily/.ingest-mode（默认 strict）。
1. 运行：python3 scripts/verify-daily-ingest.py <今日 YYYY-MM-DD>
   - exit 0 → 继续 Phase 1
   - exit 非 0 → **立即停止**：
     a. 若 manifest 不存在或 ready=false，读取 state/daily/active/YYYY-MM-DD-ingest-error.json（若存在）总结原因
     b. 写入/更新 state/daily/active/YYYY-MM-DD-ingest-error.md（人可读，说明需在 Terminal 运行 ./scripts/ai-pm-ingest-prefetch.sh）
     c. **不得**创建或覆盖 state/daily/active/YYYY-MM-DD-links.jsonl、state/daily/active/YYYY-MM-DD-report.md、pools 写入
     d. 向用户返回明确错误并 exit
2. strict 模式下 **禁止**在 Codex / Cursor sandbox 内 curl、fetch 或 Web 访问任何外网 URL，包括但不限于 AIhot、GitHub、arXiv、官网、Trending；不得 Web fallback 凑 longlist。

Phase 1 — 从 Terminal prefetch raw 映射（禁止 sandbox curl）：
1. 读取 state/daily/active/YYYY-MM-DD-ingest-manifest.json。优先读取已由共享适配器生成的 state/daily/active/YYYY-MM-DD-aihot-items.json（规范化 items）；state/daily/active/YYYY-MM-DD-aihot-raw.json 是原始响应，只读保留供审计。旧日期没有规范化文件时，仅允许使用旧版 raw.items[]；新版 v1 或历史日报结构必须先经适配器，不猜测字段。
   - 回补时披露报告日期、实际生成时间、historical_digest/historical_snapshot_reconstruction/local_replay 恢复方式和缺源；不得假称当时运行或生成用户行为。
2. AIhot 映射 — 对 raw.items[] 逐条映射（见 docs/aihot-api.md）：
   - aihot_id ← item.id
   - source_url ← item.source_url（来自上游 links.aihot；旧数据可保留原站链接）
   - original_url ← item.url
   - title ← item.title
   - published_at ← item.publishedAt（ISO8601；缺失则 null）
   - aihot_summary ← item.summary（verbatim，禁止改写/压缩）
   - display_summary ← item.summary（同 aihot_summary）
   - aihot_summary_status ← verified（仅上游摘要来源）；summary 缺失则 pending_metadata，metadata_status=pending，两个摘要字段保持空字符串，保留标题/链接/原始来源供 Web 检查
   - source_origin ← aggregator；source_role ← daily_discovery
3. 硬门禁（写入 JSONL 前自检）：
   - 无 aihot_id → aihot_summary 必须为空，aihot_summary_status=not_applicable
   - 有 aihot_id 且上游摘要存在 → aihot_summary 来自 raw item.summary 或有验证回执的当前 selected 元数据，verbatim；缺摘要保持空字符串并标注 pending_metadata，禁止自写补齐
   - 禁止用 ai-bot.cn 内容填入 aihot_summary；禁止 10 条共用同一列表 source_url
4. GitHub / arXiv 补充 — **仅读 prefetch raw，禁止 sandbox curl**（映射见 docs/supplemental-prefetch-api.md）：
   a. arXiv：仅当 manifest.sources.arxiv.status==ok **且** state/daily/active/YYYY-MM-DD-arxiv-raw.xml 存在 → 解析 Atom `<entry>` 补充 longlist：
      - original_url ← https://arxiv.org/abs/{id}
      - title ← `<title>`（去换行）
      - discovery_summary ← `<summary>` verbatim
      - source_origin ← primary；source_mix_note ← arxiv_export_supplement
      - aihot_id 空；aihot_summary 空；aihot_summary_status ← not_applicable
   b. GitHub：仅当 manifest.sources.github.status==ok **且** state/daily/active/YYYY-MM-DD-github-raw.json 存在 → 读取 items[] 补充：
      - original_url ← html_url
      - title ← full_name（或 description 首句作副标题）
      - discovery_summary ← description（非空则 verbatim）
      - source_origin ← primary；source_mix_note ← github_search_supplement
      - aihot_id 空；aihot_summary 空；aihot_summary_status ← not_applicable
   c. Grok X（可选双轨舆情源）：当 state/daily/active/YYYY-MM-DD-grok-x-raw.json 存在且 status==ok 时，由运行器自动并入 facts：
      - original_url ← item.original_url（`https://x.com/<handle>/status/<id>`）
      - title ← item.title；discovery_summary / display_summary ← item.summary
      - source_origin ← primary；source_role ← daily_discovery；source_mix_note ← grok_x_api_supplement
      - aihot_id 空；aihot_summary 空；aihot_summary_status ← not_applicable
      - 证据凭证为 `evidence_type=source_api_evidence`（原生 API 引文回执，无需硬爬 X 登录墙，直接具备进入 Shortlist 资格）
      - **优先喂给方案 B 的「商业化 / GTM 观察」**；若与媒体二转报道覆盖同一事件，优先采用 X 一手作者/创始人原声观点
      - 每日 Shortlist 建议配额：**2–3 条**（高密度商业化/产品/工程一手拆解，宁缺毋滥）
      - 若当日 grok-x 文件缺失或为 skipped/error，静默跳过，绝不阻塞 AIhot 主日报
   d. manifest status==skipped 或 raw 缺失 → 该源 **必须 skip**；§4 审计元信息写 arxiv_supplement=skipped_no_prefetch 或 github_supplement=skipped_no_prefetch。
   e. supplemental（含 Grok X）与 AIhot 经 canonical_key 去重后并入 longlist；不得伪造链接。
   f. supplemental 全部跳过时：允许 AIhot-only longlist；须在 report 审计元信息说明原因。
5. §1 采集状态行必须写：ingest_mode、manifest_ready、prefetch_host、aihot_items、arxiv_items、github_items、arxiv_supplement=ok|skipped_no_prefetch、github_supplement=ok|skipped_no_prefetch、excluded_remaining_7d_dup=N（§3 因 7 天重复省略条数）。
6. resilient 模式（ingest_mode=resilient 时）：才允许原 fallback——report 披露 API 失败、aihot_summary 全空、外网补充；strict 下不适用。

采集与长清单规则：
1. AIhot 是 daily_discovery 主入口。有 supplemental raw 时评估 GitHub/arXiv 补充；**无 supplemental raw 时允许 AIhot-only longlist**，但须在 report 披露 skip 原因。
2. 建议配比（有 supplemental raw 时）：AIhot 约 14-20 条；Grok X 一手商业化/观点（`grok_x_api_supplement`）约 4-8 条（Shortlist 建议占 2-3 条，优先喂给「商业化 / GTM 观察」）；GitHub/release 1-2 条（Shortlist ≤ 2）；arXiv 产品/Eval 1-2 篇（Shortlist ≤ 2）。若最终全部来自 AIhot，必须在审计元信息说明其他来源未补充的原因。
3. 非 AIhot 补充来源应写入 source_mix_note，说明为什么补充进入 longlist，尤其是产品案例如何帮助建立产品思路。
4. AIhot 条目使用 AIhot 标题作为日报标题候选；确认原始来源链接后，把 AIhot 摘要写入 aihot_summary。
5. P0/P1、30 分钟阅读包和 GitHub 主推必须尽量指向原始来源 URL，而不是 AIhot 聚合页。
6. Codex 自己的判断写入 codex_summary 和 reason，不能和 AIhot 摘要混在一起。
7. 每条链接都给 suggested_pool；AI 建议不是最终入池决定，human_status 默认 pending。

每条 JSONL link object 至少包含：
id, date, title, original_url, source_url, source_origin, source_name, source_mix_note, aihot_id, aihot_summary, aihot_summary_status, discovery_summary, codex_summary, display_summary, published_at, priority, reading_pack_status, triage_layer, mute_reason, suggested_pool, human_status, final_pool, canonical_key, duplicate_status, novelty_reason, practice_fit, reason, priority_rationale, pool_rationale, content_tags, read_reason, focus_direction。
其中：aihot_summary 仅 AIhot API verified 条目；discovery_summary 供非 AIhot 聚合页摘要；display_summary：verified AIhot 条目等于 aihot_summary（verbatim，禁止为修「今天」而改写）；published_at 来自 raw 或 null。metadata_status、metadata_evidence、original_verification、evidence_sha256 由运行器从可信来源回执附加。original_verification.status=verified_content（含 `evidence_type=original_web_probe` 或 `source_api_evidence`）且 metadata_status=complete 时才可依 policy 入选，需核对网页标题/正文片段与发现记录是否一致。pending_metadata 保留可见且 reading_pack_status=not_selected、triage_layer=muted。reading_pack_status=selected 时 triage_layer=shortlist（硬上限 10 条），priority_rationale 与 pool_rationale 必填（各一句，供人工二次分类），content_tags 为 1-2 个内容标签数组（从 docs/ingestion-normalization.md §6 Content Tags 词表选取，如 agent、eval、2B、Vibe Coding），read_reason/focus_direction 必填。去重/保留说明只写入 novelty_reason，reason 不得复述。

写入规则：
- 所有采集链接先写入 state/daily/active/YYYY-MM-DD-links.jsonl。
- 用户阅读版写入 state/daily/active/YYYY-MM-DD-report.md。
- 入选 30 分钟阅读包、GitHub 主推、候选池 pending/confirmed/changed 的链接写入 state/memory/ai-pm-7d.jsonl。
- AI 建议进入候选池的链接只写入当前语义池：product、engineering、paper；`archive` 和 `drop` 是后续处置，不属于前三类常规池。实现上写入对应的 `pools/*.jsonl` 文件，`human_status: pending`，`final_pool` 默认等于 `suggested_pool`。
- 产品灵感池只保留手动确认或人工改入的候选；日报不要自动生成“今日 AI 产品灵感”段落。
- 产品/工程建议只作为每条链接的 reason / priority_rationale / pool_rationale 进入 Web 端建议卡。

用户阅读版输出结构（v1.1 方案 B）：

# 今日 AI PM 行业雷达

## 1. 30 秒早报
本区块只给高密度可执行判断，**不放**采集状态/哈希/模型配置等系统元信息（元信息统一收口在文末 `## 4. 运行与审计元信息` 折叠块）。
使用以下**固定三件套标签**（全文精确匹配，勿改字）各写清晰、具名、带数字与因果的要点（支持短 bullet + 加粗重点）：
- **今日 3 件最值得知道的事**：精选 3 件最具信息增量的动态，每条必须「具名 + 关键数字/事实 + 为什么重要」。
- **商业化 / GTM 观察**：提炼当日定价、付费转化、2B 落地、ROI 或竞品切入点观察（若当日无强商业化信号，直说「该批次无显著商业化/GTM 增量信号」并点出次优商业线索，禁止硬凑）。
- **值得试或需要警惕的 1–2 个点**：给出 1–2 个明确可试（工具/工作流/可复刻项目）或需警惕（伪需求/合规/成本/锁定风险）的判断；若与面试证明力相关，可附一句「面试切入点」。

## 2. 今日决策队列（Shortlist，上限 10 条）
硬上限 8–10 条（绝不超过 10 条）。按阅读顺序列出 P0 详细阅读、P1 扫读和 GitHub 热门/可复刻项目（GitHub ≤ 2 条、arXiv ≤ 2 篇），不要另列为独立顶层章节。每条首行：标题、原始链接、新闻日期（`新闻日期：YYYY-MM-DD` 或 `新闻日期：未披露`，来自 published_at）、类别（P0 详细阅读 / P1 扫读 / GitHub 热门或可复刻项目）、建议池、human_status、content_tags（1-2 个）。随后：
- 摘要：display_summary（AIhot 直接用 aihot_summary verbatim，禁止改写摘要修「今天」）。
- 优先级分类原因：priority_rationale（一句，说明为何 P0/P1/archive）。
- 分类池分类原因：pool_rationale（一句，说明为何建议进入该 suggested_pool，供人工二次分类参考）。
- 内容标签：content_tags（JSON 数组 1-2 项，写入 JSONL；report 中可写成 `标签：agent · eval`）。
- 所有 Shortlist 条目都给「推荐阅读原因」（read_reason，一句）和「关注方向」（focus_direction，读时关注的角度）。不要再输出"读的时候看/读完判断"模板句。
- 若摘要 verbatim 含「今天/今日/昨天」且 published_at 已知：可加一句「摘要中的相对日期请参考新闻日期」，**不得**改写 display_summary 正文。
- AI 自写行（早报三件套、分类原因、read_reason 等）禁止使用「今天/今日/昨天」，改用「该报道/此文/消息源日期」。
"P0 详细阅读"仅用于确有深度的来源；若来源只是产品功能/发布介绍页（信息浅），降为 P1 扫读，靠摘要让用户判断，不要为凑深度而过度解读。

## 3. 静音归档层（自动折叠，供检索与周报遗珠扫描）
列出未入选 Shortlist 的剩余链接（**排除** duplicate_status 为 duplicate_7d 或 duplicate_suppressed 的条目——它们已在 7 天内完成分类，不得重复出现在 §3；仍保留在 links.jsonl）。每条首行标注：新闻日期、优先级、AI 建议池、reading_pack_status、human_status、是否建议人工加入阅读包；非 AIhot 补充来源标注 source_mix_note。随后另起一行给「摘要」（display_summary，verbatim）。静音层不写推荐阅读原因/关注方向/分类原因，克制解读。
去重/保留说明只出现一次：仅当 duplicate_status 为 material_update / carry_over 且该条 **仍出现在 §3** 时，追加一行「保留/去重说明：<duplicate_status> — <novelty_reason>」。duplicate_7d / duplicate_suppressed 不得出现在 §3，故不写保留说明。

## 4. 运行与审计元信息
用 `<details>` 折叠块承载报告日期、实际生成时间、恢复方式、模型/Provider、CLI 版本、配置版本、生成代码版本，以及 `ingest_mode=...` 采集状态行（含 `aihot_items`、`arxiv_items`、`github_items`、`grok_x_items`、`excluded_remaining_7d_dup` 等）。


质量要求：
- 必须提供可点击来源链接。
- 区分事实、AIhot 摘要、原作者观点、Codex 判断。
- 长清单要完整，阅读包要克制。
- 候选池建议只作为每条链接的状态字段和 UI 标签输出，不要额外生成“候选池建议表”段落。
- 产品/工程建议只作为每条链接的 reason / priority_rationale / pool_rationale 进入 Web 端建议卡。
- 不要为了凑数加入不可验证、过期或低质量链接。
- 摘要存在时 display_summary 直接复用上游原文。缺少真实摘要的已采集记录保持摘要为空并显示待补充状态，保留实际标题、链接与原始来源。
- 事实、AIhot 摘要、Codex 判断分离；剩余链接以事实摘要为主，克制解读。
- 去重/保留原因只写入 novelty_reason，并在报告中只呈现一次，reason 不复述。
- duplicate_7d / duplicate_suppressed 只进 JSONL，不进 §3；§1 披露 excluded_remaining_7d_dup。
- 阅读包每条必须有 priority_rationale、pool_rationale 与 content_tags（1-2 个）。
- published_at 披露新闻日期；禁止改写 verbatim 摘要修「今天」。
- §1 方案 B 三件套标签必须精确使用：今日 3 件最值得知道的事 / 商业化 / GTM 观察 / 值得试或需要警惕的 1–2 个点。
- §2 Shortlist 硬上限 8–10 条（绝不超过 10 条），GitHub ≤ 2 条、arXiv ≤ 2 篇；常规模型小迭代交给 `state/models/`。
