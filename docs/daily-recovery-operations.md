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

## 2026-12-16 调度审批
用户已明确批准上一轮完整调度卡：保留09:00日报，新增每15分钟/登录恢复，固定运行路径、备份/回滚与状态验收。无需再次索取同项批准。GPT-6.1 Sol 模型访问仍需诊断；调度批准不视为允许切换API计费/凭据或升级依赖。

## 2026-12-16 模型诊断更正
独立CLI0.142.5与App内置CLI0.177.4不同。现有App内置路径 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex` 已用相同ChatGPT登录和 `gpt-6.1-sol` 通过最小只读验证，因此无需先换模型或API。旧版报错不足以断言账号没有权限。新运行指纹为 `73f96336b8a60ba4c6563f38b2a2a3c065cfd8876eefc920f7effdcdf20961c1`；尚未激活。模型名称/提供方/计费方式不变，仅切换到本机已安装新版CLI，仍按版本确认门禁处理。

官方依据：[0.159.1发布](https://github.com/openai/codex/releases/tag/rust-v0.159.1)、[模型说明](https://learn.chatgpt.com/docs/models)、[登录与计费](https://learn.chatgpt.com/docs/auth)。

## 已批准的调度安装入口
`python3 scripts/daily-schedule.py install` 接收显式 `--code-root`、`--data-root`、`--workbench-root`、`--database`、`--python-bin`、`--node-bin`、`--codex-bin`。`render` 输出两份配置供检查，`daily`/`recovery` 是固定调度入口；无 shell 命令拼接。安装前检查全部入口与可执行工具，备份现有plist与启用凭据；仅在两服务bootstrap/print验证成功后发布scheduler.json。失败时尽量恢复所有文件/服务，任何恢复失败均显示enabled:false。

当前原始checkout都有未提交工作，正式后台固定引用 `.codex/worktrees` 中已审查commit的独立运行checkout；数据根仍为 `/Users/jiexinlv/CortexOps`，数据库仍为原Workbench数据库。PR合并后可在同一安装入口切换到合并版本，不覆盖原始WIP。09:00按主机系统时区触发，本机已确认系统为Asia/Shanghai；TZ环境只约束进程日期。

## 2026-12-16 部署验收
用户批准后已安装两项服务并核验加载，恢复服务已人工再次唤醒。09:00日任务保留，900秒恢复及两项RunAtLoad启用。原plist备份位于 `/Users/jiexinlv/CortexOps/state/daily/backups/schedule-20261215T173124Z-a13ab8e1`。正式代码固定在 `/Users/jiexinlv/.codex/worktrees/cortexops-daily-runtime/CortexOps`（d2ba4a5），事务导入固定在 `/Users/jiexinlv/.codex/worktrees/cortexops-recovery-runtime/CortexOps-web-workbench`（9e44c85），原始脏checkout未覆盖。87项后端测试、2项shell测试和独立调度复核通过。

同一ChatGPT账号/同一gpt-6.1-sol的对照：独立0.142.5探测失败，App内置0.177.4探测成功。仅切换CLI执行路径即可保留所选模型及订阅登录，无需API迁移或安装升级。尚待新运行指纹确认，后台不自动激活。现有服务退出码1表示仍有待模型确认任务，已正确加载并执行；不是安装失败。12/16实时任务已采集三源并等待同一模型门禁。

凭据：`state/daily/recovery-cli-comparison.json`、`recovery-app-cli-preflight.json`、`recovery-scheduler-verification.json`、`scheduler.json`。确认绑定具体配置版本，版本再次变化需要重新确认；当前确认对象为App现有CLI0.177.4 + GPT-6.1 Sol + OpenAI官方提供方 + 现有ChatGPT登录。

## 2026-12-16 新运行版本确认已收到
用户明确确认App内置CLI0.177.4、GPT-6.1 Sol和现有ChatGPT登录，并要求恢复14天生成与导入。确认绑定指纹 `73f96336b8a60ba4c6563f38b2a2a3c065cfd8876eefc920f7effdcdf20961c1`，按队列流程重新验证后激活，无需再次询问同项许可。

运行版本确认已消费，最小只读验证通过，runtime已激活为ready；active指纹与用户批准版本一致。正式队列开始生成，保留当日优先级；最终完成状态以逐日发布与导入回执为准。
