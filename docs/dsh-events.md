# DSH 工具事件与协议能力

以 DSH 0.4.0-rc.1 为基线。Agent Bridge 优先建议内核使用自己的文件、搜索和终端工具，保留原有沙箱和审批。经授权的 DSH 工具通过当前会话的 MCP 连接补充能力。监听活动不改变执行方，也不会为了统计而再次调用工具。

## 按执行方选择订阅

| 路径 | 界面显示 | 插件可观察 | 执行前可拦截 | 历史与回放 |
| --- | --- | --- | --- | --- |
| DSH 直接调用 | 宿主工具记录 | `tools/*`，开启日志时另有 `session/event` | DSH 工具策略和中间件 | 有日志时可查成对的 `tool/call`、`tool/result` |
| 三种协议经 MCP 调用 DSH | 内核回报的卡片 | 宿主执行管线，另有下文的活动通知。收到有效回执时可以关联 | 进入宿主工具管线后适用 DSH 策略。撤权会阻断后续调用，结果可能被扣留 | 根调用不写入模型历史。工具自己提交的子调用、文件记录可单独存在 |
| ACP 自带工具 | 当前主会话的工具通知、活动日志 | 通过 `tool_call` 与 `tool_call_update` 汇总为只读通知 | 仅在对端事先请求权限或提供可用的执行前策略接口时 | 可查看已保存的活动，恢复阶段的历史不再次发出通知 |
| Claude Code Stream JSON | `tool_use` 与 `tool_result` | 当前主会话的只读通知 | 仅经 CLI 发起的权限请求 | 可查看 DSH 时间线和已保存活动，恢复原线程不重放工具 |
| Codex App Server | 项目开始、完成与执行结果 | 当前主线程的只读通知 | 仅经 App Server 发起的审批请求 | 可查看已保存活动，加载时可回放可见对话文字 |
| 历史导入 | 预览及对话摘录 | 会话中的导入记录 | 无工具执行 | 摘录排除调用和结果，打开历史不重新执行工具 |

DSH 正常运行时，消息流和回合可通过 `agent/status`、`agent/assistant-stream` 和 `session/event` 的 `turn/start`、`assistant/message`、`turn/end` 观察。只有会话真正提交的记录会出现在会话事件里。内核内部的多次模型请求、子任务、工具活动与 DSH 回合没有一一对应关系。外部终端的[活跃会话](live-sessions.md)使用独立的消息路径。

成功执行的宿主工具通常依次经过 `tools/pre-execute`、`tools/execute`、`tools/post-execute` 和 `tools/result`。前三者是中间件，拒绝和取消可能跳过部分阶段。会话中的 `tool/result` 包含模型工具响应。Bridge 不为外部活动追加孤立响应，也不代发执行或审批钩子。

## 订阅只读活动

已有插件需要显式订阅这一 Cordis 事件。它使用当前 Agent 的作用域。每次收到冻结的扁平对象，同一调用的状态和关联信息可更新。返回值无法改变执行或授权。

```js
ctx.on('dsh-agent-bridge/tool-activity', event => {
  const key = event.sessionId + '/' + event.callId
  observations.set(key, event)
})
```

| 字段 | 含义 |
| --- | --- |
| `sessionId`、`provider`、`turn` | DSH 会话、此次实际使用的提供方和回合号。没有可核对的回合号时省略 `turn` |
| `protocol` | `acp`、`stream-json` 或 `app-server` |
| `callId` | Bridge 分配的随机关联 ID，同一请求中保持稳定。后续请求复用厂商 ID 仍是新调用 |
| `kind` | 受限分类，如 `read`、`edit`、`execute`、`search`、`other`。不发送原始工具名、参数、路径、输出、原生线程 ID 或凭据 |
| `state` | `pending`、`in_progress`、`completed`、`failed`、`rejected`、`cancelled`、`unknown`。没有终态回执时，即使回合已停止，也只能报告结果未知 |
| `origin`、`hostCallId` | `kernel` 表示普通内核回报，`mcp` 表示 MCP 活动尚无可核对的宿主关联，`dsh` 表示已匹配宿主调用，并带有对应的 `tools/*` 调用 ID |

**统计时按调用更新，不能按通知条数累加。** 宿主执行以 `tools/result` 为准。收到 `origin: 'dsh'` 时用同一会话的 `hostCallId` 关联，保留内核报告的结果和宿主实际结果两份事实。MCP 服务为每次调用返回独立的 `_meta['dsh/call']` 回执，限当前请求、同一工具和一个内核调用 ID 使用。对端可能丢弃元数据，或授权在返回前已撤销。这时保留未关联活动，不按名称、参数、时间或顺序猜测，不把这类通知当成额外的宿主执行。活动通知不持久化，不提供重连补发。当前连接的工具卡片最多保留 64 条。

## 协议能力

| 能力 | ACP | Stream JSON | App Server |
| --- | --- | --- | --- |
| 恢复和分支 | 取决于对端声明和已保存的绑定、游标 | 原 UUID 续接，按消息 UUID 分支 | 校验线程 ID，按已完成回合游标分支 |
| 取消与插话 | 取消需终态确认。仅明确支持原子拒绝的连接提供插话 | 支持中断，不提供回合内插话 | 支持中断，不提供回合内插话 |
| 命令与压缩 | 使用当前命令目录与回执 | CLI 命令目录和压缩通知 | 技能目录和线程压缩 |
| 子代理 | 按声明和实际更新显示 | 已确认归属的任务 | 已确认归属的线程 |
| 推理强度与用量 | 以配置项和用量通知为准 | 使用可核对的用量和窗口，不提供独立推理强度设置 | 按模型支持的推理强度及用量更新 |

子代理不能把自己的工具 ID 或审批冒充为父会话。只有可定位的子任务才提供停止操作。能力随 CLI 版本和当前连接而变，详见[原生协议说明](native-protocols.md)。

## Web 宿主实测

在 macOS 上安装本地归档，启动 DSH 0.4.0-rc.1 Web 和 Chrome。[独立监听插件](../test/fixtures/web-observer.mjs)只记录事件类型、状态及关联信息。以下为[浏览器用例](../scripts/check-web.mjs)的观察结果。三种 CLI 均为模拟对端，宿主、工具服务和 MCP 连接实际运行。

| 路径 | 活动通知 | 宿主工具执行 | 会话提交 |
| --- | --- | --- | --- |
| App Server 命令、ACP 自带工具 | 同一调用从 `in_progress` 到 `completed` | 无 | 用户消息与助手消息位于回合中，无工具记录 |
| Stream JSON 模拟 Bash 返回错误 | 同一调用从 `in_progress` 到 `failed` | 无 | 工具失败后本回合仍可正常回复，无工具记录 |
| 同回合 MCP 调用 `get_goal` | 从 `mcp` 更新为 `dsh`，调用 ID 不变 | 四个管线阶段依次各一次，均与回执的 `hostCallId` 匹配 | 无 `tool/call`、`tool/result` |
| 导入并再次打开含工具记录的 Claude 历史 | 无 | 无 | 仅一次 `plugin:dsh-agent-bridge/history`，无回合或消息 |

导入时按本机默认登录解析可用配置，预览版本包含所选提供方。删除后重建同名配置需要重新预览。摘录和原生续接意图均限定在导入时的配置，其他账号不能凭名称继承。Web 中的模拟 Bash 只发出协议报告，没有启动 shell。真实客户端是否保留 MCP 回执仍取决于客户端行为。

## 隔离验证

[只读插件](../test/fixtures/event-observer.ts)仅在测试环境加载，不导入 Bridge 实现，不进入安装包。[DSH 工具与 MCP 回环](../test/acp-mcp-bridge.test.ts)覆盖管线顺序、会话日志及撤权。[ACP 流](../test/kernel-switch.test.ts)使用模拟协议对端、真实 DSH 工具服务和本机 MCP 回环，检查同名并行调用、重复通知、回执冒用、拒绝、未知结果和恢复回放。[历史导入测试](../test/history.test.ts)检查导入记录和工具事件。模拟对端的通过结果不能证明任意 CLI 或第三方插件均保留关联回执。
