# 日报恢复运行与验收

## 当前状态

2026-12-19，PR #55 已合并并同步至后台代码。日报运行态已通过指纹绑定审批与只读 READY 探测，active 模型为 gemini-4-neon-medium，状态为 ready，CLI 为 agy 1.6.0。11/30–12/13 共 14 个历史任务已通过控制入口恢复暂停。切换期间核对的 472 个已发布日报、数据库、记忆与池文件哈希一致，备份与审批回执保存在 state/daily/backups 下的 medium-activation 批次。

2026-12-18用户确认本轮代码与测试Freeze，并结束新CLI版本审批。2026-12-06至12-13的新版日报生成与Web导入从本轮范围中撤销。11月30日至12月13日全部14条历史job已通过pause控制冻结，现有raw与evidence文件保留。未来重新启动该历史范围须有新的用户指令。

冻结实现基线为后端d04133a、前端2536696，分别通过139项和190项测试。类型检查、改动文件eslint、正式webpack构建和聚焦逻辑复核通过。代码变更交付于Draft PR53/54，本次收口只更新决策文档与PR元数据。

证据新版完成11月30日至12月5日6天发布与导入。其余8天保留原日报和导入记录。历史Web当前664条日期关联记录，已采集证据709条，另45条作为本轮明确保留的导入覆盖缺口。12月17、18日实时日报已生成并导入。

证据盘点恢复68条摘要，12条仍待补全。原文复核682条可读取、6条跳转受限、21条内容不可用。核验时间按实际补核时间保存。上述结果保留于14份evidence.json和对应回执中。

原批准CLI0.177.4配置指纹为 `73f96336b8a60ba4c6563f38b2a2a3c065cfd8876eefc920f7effdcdf20961c1`。App自动更新后的CLI0.178.0-alpha.5候选指纹为 `85e2208698376e654f3663d5168bc3ea3a5fe79b6d9705ad2937fcfe2542e4f3`。用户选择在本轮结束版本验证与激活流程，runtime门禁保留其记录。

## 运行路径与调度

后台09:00日报与每900秒恢复服务已获用户批准并安装；两者均RunAtLoad，恢复服务已人工再次唤醒并验证。本机系统时区已确认Asia/Shanghai，日历09:00据此触发。

- 数据根：`/Users/jiexinlv/CortexOps`。
- 后端固定代码：`/Users/jiexinlv/.codex/worktrees/cortexops-daily-runtime/CortexOps`，提交d04133a。
- Workbench固定代码：`/Users/jiexinlv/.codex/worktrees/cortexops-recovery-runtime/CortexOps-web-workbench`，提交2536696。
- 数据库：`/Users/jiexinlv/CortexOps-web-workbench/prisma/dev.db`。
- 模型程序：`/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`。
- 原调度备份：`state/daily/backups/schedule-20261215T173124Z-a13ab8e1`。

原始两个checkout的未提交工作未覆盖。代码通过后端Draft PR#53与前端Draft PR#54交付，尚未合并。后台固定使用已审查提交；合并后可用同一安装入口切换代码路径。

状态查询：

```bash
python3 /Users/jiexinlv/.codex/worktrees/cortexops-daily-runtime/CortexOps/scripts/daily-jobs.py --data-root /Users/jiexinlv/CortexOps status
```

以下人工唤醒入口供后续运维查询，当前14天历史job的Freeze应由新的用户指令解除。

人工唤醒恢复服务：

```bash
launchctl kickstart gui/$(id -u)/com.cortexops.daily-recovery
```

`daily-schedule.py install`使用固定argv与显式路径，检查入口和执行权限、备份原plist后安装；两服务bootstrap/print通过后才发布scheduler.json。失败时尽量恢复所有文件/服务，恢复失败明确enabled:false。服务日志在state/daily/scheduler-logs。日常任务优先，恢复仅处理已提交日期；本轮没有扩展88天历史发现。

## 模型变化与恢复

同一ChatGPT账号和gpt-6.1-sol的对照显示：旧独立CLI0.142.5失败，App内置0.177.4成功。旧版报错不足以断言账号没有模型权限。官方依据：[模型说明](https://learn.chatgpt.com/docs/models)、[0.159.1发布](https://github.com/openai/codex/releases/tag/rust-v0.159.1)、[登录与计费](https://learn.chatgpt.com/docs/auth)。

个人全局模型切换不改日报配置。模型/提供方/端点/CLI身份发生变化或遇到兼容错误时，保存待办并通知，等待绑定具体指纹的明确回复，最小只读验证成功后才恢复。通知送达或点击收到不激活。App更新后产生新指纹，也遵循同一规则。

成功来源不重复请求；模型恢复后先盘点，raw齐全就只生成。已完成且源未变的报告复用，不再次调用模型。`recover --report-only`不请求来源，`recover --source-only`不调用模型。失败/暂停/锁竞争分别显示，未完成状态不虚报成功。

用户显式重试整个 job 时，worker 保存 `retry_failed_evidence`，下次正常恢复执行一次有请求数量上限的失败原文验证重查。登录、内容不足和跳转失败也会重查，已成功验证的证据和有效 raw 继续复用。暂停、source-only、report-only 和采集失败会保留该重试标记，采集成功后清除。普通自动恢复继续将静态验证失败留待人工处理。独立证据命令可用 `--retry-failed` 执行相同行为，`--refresh` 会重查全部原文结果。

## 发布、导入与实际使用

每篇report/job/links/attempt绑定实际runtime指纹、模型、CLI及生成代码字节哈希。原始事实和摘要不改写；七天去重使用目标日期之前的数据，回放memory/pools隔离。发布标记最后写入；每日期同一SQLite transaction导入report与signals，提交前重验版本与两份SHA。

初始三篇历史报告及当日日报只补充配置留痕成为revision2，旧版本、原判断、ID与实际生成时间保留，没有重新调用模型。新版移除的旧条目保留于daily_revision；重导保留人工优先级、分类、阅读与处理状态。导出不直接改写哈希保护的成品。

原站可达性等证据不足时不强行入选阅读包。全部可信摘要与http(s)来源链接在历史回顾入口可读；用户实际查看、明确已读、分类确认和任务完成分别记录，当前回顾使用真实当前时间。有证据的历史补录保留证据和发生/录入时间；本轮未伪造任何历史行为。

## 验收与备份

当前Freeze逐日清单为`outputs/dashboard-repair-2026-12-18.md`，机器回执为`state/daily/dashboard-freeze-receipt.json`。首版历史验收清单为`outputs/daily-recovery-2026-11-30_2026-12-13.md`。机器证据：state/daily下的recovery-acceptance.json、recovery-publication-audit.json、recovery-idempotency.json、recovery-web-ssr-check.json。

后端当前139项测试通过，格式校验失败保留私有诊断产物。前端阅读流程已通过隔离浏览器的增删、限定范围确认、双标签版本保护与同版/新版重导验收。前端最终190项测试、类型检查、改动文件eslint、正式构建及聚焦逻辑复核通过，实际3014预览已更新为2536696。全量eslint仍有1个本轮未改动的summary-tooltip.tsx:51基线问题。

2026-12-16首版验收的真实重复执行退出0，14天发布/导入回执、数据库计数和15次生成诊断均未增加或改变；所有原有数据库行保持不变。live memory/pools未改写。导入前后数据库快照分别位于state/daily/backups/2026-12-16-before-report-import与2026-12-16-after-recovery。

11/30通过完整快照中历史时间窗内3条真实数据重建，原空日报与六页原始响应保留；不能证明原历史精选成员关系。该限制已写入报告，来源完整不等于历史覆盖完全。

## 日报判断输入与结构化返回

生成脚本在临时目录保留完整可信事实供合并，将去冗余事实视图、此前七天去重历史、现行 prompt 与三份 policy 全文及 SHA256 版本组成判断上下文。正文片段沿用 4000 字符上限与截断披露，模型只需评估上下文。

日报、周报、论文雷达与月报的代码默认模型为 `gemini-4-neon-medium`。线上 `state/daily/runtime.json` 的模型切换需合入后走既有审批流程。

agy 1.6.0 结构化生成使用 `--input-format stream-json --output-format stream-json --json-schema <path>`。stdin 为单行 NDJSON `{"event":"user","message":{"content":"<prompt>"}}` 并以换行结束。最终 `event=result` 的 `result` 包含成功状态与 `structured_output`，`event=init` 提供的 `init.model` 必须与批准模型一致。旧版扁平 JSON 与 `response` 内的 JSON 继续兼容。脚本将结果写入隔离目录的 `annotations.json`，沿用事实合并、来源重验和发布门禁。Codex 调用继续兼容原文件返回路径。

prompt 小于 140,000 UTF-8 字节时内联完整精简上下文。超出时保留内联 policies，将 facts 与 history 按完整记录切成每片严格小于 38,000 字节的 JSON 数组，明确列出全部分片文件名，要求一次性并行 `read_file` 读完。分片中的记录与顺序完整保留，单条记录超限或分片后 prompt 仍超限会在模型调用前失败。会话权限为 `allow=["read_file(*)"]`、`deny=["write_file(*)","command(*)","read_url(*)","mcp(*)"]`，指令限定仅读取列出的隔离分片。该权限表达式允许文件读取，文件名范围由指令约束。临时目录继续保留 `facts.json` 与 `judgment-context.json`，失败时将两份快照留在隔离数据根的私有失败诊断目录，已产生的 annotations 也保留。

每次生成诊断记录实际 stdin 载荷的 UTF-8 字节数、SHA256 与实际 CLI 调用次数。agy 返回的数值 `usage.input_tokens`、`usage.output_tokens`、`usage.thinking_tokens`、`usage.cache_read_tokens`、`usage.total_tokens` 与 `num_turns` 按实际提供值记录，缺失为 null。旧版 `cached_tokens` 回退映射到 `cache_read_tokens`。缓存输入属于输入总量的子项，统计时沿用 `input_tokens`。`tool_calls` 优先使用 result 中的数值，字段缺失时统计 stream 中 `event=step_update` 且 `step_type=tool`、`state=DONE` 的事件数，没有 step_update 时为 null。失败退出与超时中可获得的计量也保留，诊断只提取这些计数。代码版本哈希覆盖生成、运行时及政策实现。

历史 Freeze 继续有效。2026-12-04 的真实副本已完成本地序列化验收，53 条 facts 与 198 条 history 分为 14 片，最大 37,887 字节，prompt 为 98,628 字节。482 个受保护文件验收前后哈希一致。用户于 2026-12-19 明确授权隔离副本向 Antigravity 模型服务发送判断上下文。agy 1.6.0 / gemini-4-neon-medium 的真实端到端验收通过，14 个分片实际完整读回，结构化判断覆盖全部 53 条事实，隔离日报产生 10 条 Shortlist。53 条摘要逐字保留，受保护文件哈希一致。单次结构化生成调用、num_turns=1、tool_calls=14。usage 为 input_tokens=168469、output_tokens=26118、thinking_tokens=11645、cache_read_tokens=40170、total_tokens=194587。模型身份、JSON Schema、合并与来源重验门禁均通过。本次完成单样本功能验收，Token 节省比例和筛选质量稳定性仍需后续对照评估。
