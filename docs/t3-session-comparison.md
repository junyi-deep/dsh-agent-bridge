# 多 Agent 会话管理能力对照

## 拆分后的 Agent Bridge 与 T3 Code

对照 [T3 Code main 的固定提交](https://github.com/pingdotgg/t3code/commit/5560c5f682e047909de5552e6415d6c894ce5a02) 和 [Agent Bridge 0.3.0](../plugins/agent-bridge/package.json) 的源码。T3 的 Claude Code 路径直接使用 Claude Agent SDK，Codex 路径调用 app-server。Bridge 在 DSH 会话中使用随包构建的 [ACP 适配器](../vendor/acp/README.md)，本文按 `@zaimokuza/dsh-acp-adapter@0.4.0-rc.1.4` 核对。0.3.0 增加[原生直连](native-protocols.md)，分别使用 Claude Code Stream JSON 与 Codex App Server。DSH 会话、权限和绑定仍由内置适配器协调。

| 用户操作 | T3 Code 的实现 | Bridge 的行为和限制 |
| --- | --- | --- |
| 继续上次对话 | [Claude](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L3126-L3131) 保存并恢复原生会话 ID，[Codex](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L9380-L9424) 用 `thread/resume` 续接原线程。 | [Bridge](../src/host/bridge.ts) 校验原会话的内核配置。内置适配器的 `runtime/session/session-runtime.js` 优先调用 `session/resume`，其次按能力调用 `session/load`。二者都缺失时不能保证续接。支持[在同一会话内切换](threads.md)并返回原线程。账号和协议分别保留独立绑定。 |
| 接回 CLI 历史 | [Claude](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L1634) 检查外部追加，[Codex](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L4823-L4860) 可读取原线程。 | [历史搜索](../src/host/history.ts) 遇到已绑定记录会回到原会话。Claude Code 和 Codex 支持[按原 ID 恢复](session-import.md)，并在原生记录面板增量读取可见消息。也可选择复制摘录。 |
| 确认剩余上下文 | [Claude](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L15357) 结合流式用量和压缩信息，[Codex](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L6508) 接收 `thread/tokenUsage/updated`，另有[主动压缩](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L10402)。 | 依据 ACP 上报显示占用。[本地 Claude 用量](../src/host/claude-usage.ts) 只统计匹配工作目录、会话 ID 的消息，去重后得到累计消耗。累计消耗不能直接推算上下文余量。内核公布命令时可提交原生压缩，并检查完成回执。启用[自动压缩](../src/host/context-budget.ts)后，只有实际用量达到阈值且会话可派发时才触发。 |
| 断线后判断是否重发 | [Claude](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L1980-L2011) 恢复前检查历史，防止重复提交。Codex 通过原生线程重新取状态。 | [中断恢复](../vendor/acp/src/contract/recovery.mjs) 对上次进程遗留、已派发且无终态的回合提示「结果未知」。重新连接只能证明连接可用。没有同一回合的完成证据时，先核对外部结果，禁止自动重发写操作。 |
| 点击停止 | [Claude](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L18123-L18165) 中断后等待关闭确认，超时保留强制停止选择。[Codex](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L8520) 发送 `turn/interrupt`。 | 适配器 `runtime/session/prompt-lifecycle.js` 请求取消，宽限期内无响应才关闭仍属于该回合的连接。关闭传输无法证明上游动作已撤销。Bridge 没有 T3 同等的原生进程强停确认。 |
| 批准、拒绝或回答问题 | [Claude](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L15910-L16012) 区分提问和退出计划模式。[Codex](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L7489-L8011) 按命令、文件、权限和用户输入分别处理。 | 依赖 ACP 实际发出的权限和表单请求。[合成检查](../scripts/check-acp-decisions.mjs) 覆盖单选、多选、自填、拒绝和取消。无拒绝选项时取消，非法答案不提交。不能推定所有内核版本都发布这些表单，也不能跨重启替用户回答。 |
| 搜索和调用技能 | [Claude](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/provider/Drivers/ClaudeSkills.ts) 读取技能元数据，[调度逻辑](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/provider/Drivers/ClaudeSkillDispatch.ts#L24-L65) 区分引用与命令。[Codex](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L2948) 按工作目录查询 `skills/list`，再匹配[正文中的技能引用](https://github.com/pingdotgg/t3code/blob/5560c5f682e047909de5552e6415d6c894ce5a02/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L554-L568)。 | 在 DSH 输入 `/`，显式选择内核与命令。[目录](../src/client/native-directory.ts) 以当前连接公告为准，包括空目录。[发送](../vendor/acp/src/contract/commands.mjs) 校验来源、原始参数和连接。普通正文和引用中的 `$name` 不自动触发 Bridge 命令。 |

### 自定义配置的技能隔离

Codex 配置取名 `work` 时，选择 `$review` 后草稿保留 `/acp-work:$review`，发给该配置的指令仍为 `$review`。同名 DSH 命令和内核的 `/review` 保持独立。切换目标或重连后，旧连接的选择不能直接派发。

[冷启动预览](../src/host/local-commands.ts) 只用于搜索提示。对采用标准启动方式的 Claude、Codex 别名配置，只读当前项目工作目录的常规资源，排除用户目录与上级目录。遇到[自定义启动方式、环境覆盖](../src/host/acp-defaults.ts)或无法核实的外部适配器，跳过本机文件扫描。连接后以当前配置实际公布的目录为准。相关测试见[目录隔离](../test/local-commands.test.ts)和[命令选择与发送](../test/native-commands.test.ts)。

### 原生会话和子代理

- [协议接入](../vendor/acp/src/host/subagent/bridge-children.mjs) 使用标准 ACP 子代理协商。父子消息、嵌套关系和运行状态在活动面板展示。DSH 原生只读页保存已完成的任务和结果。历史记录不能恢复旧连接的取消权限。
- [运行中追加](../vendor/acp/src/contract/runtime.mjs) 以本轮接收回执为准。无法判断结果时不重复发送。上下文占用和压缩结果分别由内核上报。
- [原生分支](../src/host/native-turns.ts) 校验来源、绑定代次和回复游标。选择过去的回合会保留原对话，在分支里继续，不撤销工作区文件。跨内核时可选同步可见文字摘录，也可另开关联分支。
