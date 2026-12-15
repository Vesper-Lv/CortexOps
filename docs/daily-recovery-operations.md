# 日报恢复运行与待审批部署

本轮只提交 2026-11-30 至 2026-12-13。所有命令均可中断后续跑；不清空有效来源、不覆盖人工反馈，不把受阻任务当作完成。

## 当前人工运行入口

代码和数据根可分开；在包含新脚本的后端 checkout 中运行：

```bash
python3 scripts/daily-jobs.py --data-root /Users/jiexinlv/CortexOps inventory
python3 scripts/daily-jobs.py --data-root /Users/jiexinlv/CortexOps backfill
python3 scripts/daily-jobs.py --data-root /Users/jiexinlv/CortexOps --workbench-root /Users/jiexinlv/CortexOps-web-workbench --database /Users/jiexinlv/CortexOps-web-workbench/prisma/dev.db recover
```

先合入关联的 Workbench PR，才可使用上面的正式前端路径。隔离验证期间使用已实现 importer 的前端 worktree；原始两个 checkout 的未提交工作不覆盖。

`backfill` 仅建立这14个日期；重复执行复用原有任务。`recover --report-only` 不请求来源，`recover --source-only` 不调用模型。状态不完整时退出非零；查看 `status` 及 System Health 区分来源、发布、导入。

## 模型变更

```bash
python3 scripts/daily-jobs.py --data-root /Users/jiexinlv/CortexOps model-propose gpt-6.1-sol
```

系统记录该模型、提供方、固定端点及实际 CLI 版本/二进制身份的指纹。用户看过配置并明确回复后，通过 System Health 或 `model-approve --date 2026-11-30 --fingerprint <显示的版本> --choice candidate` 排队；下一次 `recover` 执行最小只读验证。探测失败继续暂停，不能以通知送达代替批准，也不能跳过模型可用性验证。

2026-12-15 用户明确指定 GPT-6.1 Sol（`gpt-6.1-sol`），确认队列已处理，但账号探测失败，未激活。保留 raw 和所有待生成任务。需要先解决 CLI 对该模型的访问权限，再对同一配置重试验证；个人全局模型切换不改日报配置。

## Web 运行与数据桥接

正式 Workbench 的 `state` 已链接到后端。仅链接 `state/daily/active` 的隔离 checkout 也从其规范 realpath 推导同一数据根，控制、任务和 usage 不得分叉。控制按钮仅写请求文件；worker 独占修改 job。没有 scheduler 启用凭据时页面明确显示尚未安装。

管理中的 report/links 按 revision 和两份 SHA-256 校验，在同一个 SQLite transaction 内导入并在提交前重验。旧版移除的条目转到 `daily_revision`，保留数据库主键、人工判断和任务关系。人工反馈留在数据库；导出不会直接改写哈希保护的成品。

## launchd 部署提案（未执行）

这是审批说明，不是已安装配置。批准前不改 launchd 文件、安装脚本或环境配置。

- 现有 09:00 日任务保留，执行路径改为实际 `/Users/jiexinlv/CortexOps`，明确绑定 Workbench 和数据库路径，沿用日期 worker。
- 新增 `com.cortexops.daily-recovery`：`RunAtLoad=true`、`StartInterval=900`；以固定参数调用 `daily-jobs.py ... recover`。只处理已提交任务，不扩大历史范围；同一 worker 全局锁防重入，日常任务优先。
- 日志留在 `state/daily`；不把凭据写入 plist。脚本、Python、Node/CLI 使用已验证的绝对路径。
- 安装前备份现有 plist；安装后用 `launchctl print`、人工唤醒和队列状态验收。成功后写 scheduler 启用凭据。回滚卸载新增服务并恢复旧 plist；原始数据、版本和数据库反馈保留。

依赖审批卡：
1. 要安装/升级什么？只更新现有日报 launchd 绑定并新增每15分钟恢复服务；不安装或升级软件包。
2. 为什么需要它？不用它能不能做？让断网、关机或模型恢复后的任务自动续跑；不批准仍可手动运行。
3. 它是生产依赖还是开发依赖？本机正式运行调度配置。
4. 是否有更轻量替代？手动运行相同 CLI；无法提供持续恢复。
5. 是否会影响构建、部署、数据库或运行时？会启用后台执行及正常日报导入；不改 schema。错误路径可能造成反复失败，使用固定路径、锁及暂停门禁控制。
6. 版本选择依据是什么？使用当前已验证的 Python、Node 和 Codex；模型和 CLI 变更仍需指纹确认。
7. 不批准会怎样？代码和已补齐来源保留，后台15分钟唤醒不启用。
8. 我的建议：批准调度部署，但先确认 GPT-6.1 Sol 在 CLI 验证成功，再启用模型生成。

## 验收证据

实际回补验收：`outputs/daily-recovery-2026-11-30_2026-12-13.md`、`state/daily/recovery-acceptance.json`。备份：`state/daily/backups/2026-12-15-before-recovery`。本轮来源14/14完整，原有27份 raw 校验值不变；模型受阻时日报与导入仍分别显示0/14，不能宣告全部回补完成。
