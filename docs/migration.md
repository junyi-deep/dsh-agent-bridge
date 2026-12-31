# 从内置 ACP 的团队插件迁移

Team 继续使用 dsh-super-agent-team 和原存储域。Agent Bridge 单独安装，沿用 sat-acp 配置、自定义配置 ID、原生会话选择、接续记录和 dsh-acp 目录。已有会话的内核不能自动改成其他内核。

1. 等待运行中的对话、审批和任务结束，退出 DSH。备份对应 profile 目录和 dsh-acp 目录，包含数据库的 WAL 文件。备份仅保存在本机。
2. 无外部内核需求时可只升级 Team。要保留外部会话，请在同一次停机期间先更新 Team，再安装 Agent Bridge。独立上游适配器已经启用时，Bridge 让出内核注册权。
3. 检查 profile 的 cordis.patch.yml。仅将 id 为 sat-acp 的原条目名从 dsh-super-agent-team/acp 改成 dsh-agent-bridge/acp。保持原配置内容和所有自定义 ID 不变，不要把 dsh-acp-adapter 的设置直接覆盖到 sat-acp。若找不到既有配置但存在历史绑定，先恢复原配置再启动。
4. 启动后核对内核、旧会话、新会话默认值、指令和待办。缺失内核的成员应保持原身份。无法确认上次执行结果时请先核对，再决定是否重试。

如需回退，在宿主空闲时退出，恢复同一份 profile 及其对应数据库备份后重新启动。已开始新工作时先保全新数据，避免覆盖迁移后的变更。

## 使用离线迁移工具

先对目标 profile 做预检。源码目录可运行 `node scripts/migrate-bridge.mjs <profile目录>`，已安装包可运行 `node <profile目录>/node_modules/dsh-agent-bridge/lib/migrate-bridge.mjs <profile目录>`。只有输出 `migration-needed` 时才需要在相同命令末尾加 `--apply`。工具在配置旁写入仅当前用户可读的备份，随后只替换旧模块名。输出 `unchanged` 代表未改动文件，不代表已经验证账号或历史会话。配置冲突时请先处理冲突，不要删掉配置重建。

新包不会代替用户确认挂起的工具申请。请在升级前处理完需要应答的请求，升级后遇到绑定不一致、结果未知或授权变更时，从原会话核对。不要仅凭会话同名重新绑定或补发。

## 分别更新或卸载

两包独立记录版本。在 DSH「插件 → 发现」刷新同一索引，只更新需要升级的卡片。请先结束当前对话、工具请求和编排任务。按宿主提示重启，检查另一包的版本和入口。

- 只保留 Agent Bridge 时，在「已安装」中卸载 Super Agent Team。原生会话仍可使用外部内核，团队派发、审批与任务面板停止工作。
- 只保留 Team 时，先让依赖外部内核的团队停止派发，再卸载 Agent Bridge。DSH 内核仍可用。原有外部会话需要重新安装 Bridge 并恢复相应的内核与配置后才能继续。
- 卸载插件不等于删除对话。需要保留历史时，请备份配置和数据库，不要删除 profile 或勾选清除数据。重装时使用原 profile，核对原生会话绑定后再发送消息。

卸载 Bridge 或从旧合并版只升级 Team 后，DSH 可能保留 `sat-acp` 配置并显示 `entry sat-acp not found`。在没有启用 ACP 的情况下，这条提示不影响 Team 和 DSH 原生会话。重装 Bridge 后若仍有提示，请检查配置中的模块名与内核 ID。

## 从原 Git 仓库安装的独立 Bridge 更新

0.2.0 及更早版本仍固定在原仓库原提交。新仓库的发现地址为 `https://github.com/junyi-deep/dsh-agent-bridge`。加入此索引后，如果 DSH 按旧仓库地址匹配来源，只显示有新版本，请先让所有会话空闲、退出并备份 profile 和 dsh-acp。使用同一个 profile 更新同名包到新索引提供的完整 Git 安装地址，核对新仓库、40 位提交号和 `&path:/agent-bridge`。不要装两份，也不要清除数据。已经是 `dsh-agent-bridge/acp` 的配置无需重命名。重启后核对历史和原生续接，再移除不再使用的索引。仍需从旧索引更新其他插件时可保留它。

## ACP 配置页显示「ACP 配置无效」

使用内嵌适配器时，请先将 Agent Bridge 升级到 0.3.1 或更高版本并重启 DSH。旧版在读取设置、刷新账号用量和重命名内核时可能误用独立适配器的配置标识。升级会继续使用原来的 `sat-acp` 条目，无需复制环境变量或重建账号。

如果仍然报错，先检查当前 profile 的 `cordis.patch.yml` 中是否有重复的 `sat-acp` 条目，以及已有条目的模块名是否为 `dsh-agent-bridge/acp`。单独安装的 ACP 适配器仍有独立的设置。请保留它自己的条目、历史和凭据。

## 从独立迁移版 0.2.1 更新到 0.3.x

在同一索引升级即可。继续使用原有 `sat-acp`、`dsh-acp`、`super_agent_threads` 和会话 ID。Bridge 不会自动切换既有会话的协议、账号或提供方。可选的上下文阈值存放在新域 `agent_bridge_context`。首次[切换内核](threads.md)后，暂停使用的原生线程随现有 ACP 数据库保存。降级前切回需要继续的内核，完整备份 DSH 和 ACP 数据。旧版无法读取其他停用线程。新增的[托管程序与账号](manager.md)位于用户目录，卸载插件时不会删除。
