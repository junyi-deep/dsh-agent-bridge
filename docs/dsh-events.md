# DSH 事件兼容性核对

核对基线为 Agent Bridge 0.3.1（012da16）、本地 DSH 0.4.0-rc.1 和内置 ACP Adapter 0.4.0-rc.1.4。本文描述该版本现状，目标设计见[单插件架构](architecture.md)。

## 先看谁执行了工具

| 一次成功的调用 | DSH 工具执行钩子 | 会话日志内成对的工具事件 | 界面如何得知 |
| --- | --- | --- | --- |
| DSH Agent Loop 直接调度宿主工具 | 有 | 有 | DSH 标准工具记录 |
| 外部内核通过 MCP 调用 DSH 工具 | 经过 DSH 调度时有 | 当前桥接调用没有为根调用开启日志 | 内核回报的活动、部分宿主工具自身记录 |
| Claude Code 自行执行 Bash，或 Codex 自行运行命令 | 内核的活动通知不会触发 | 没有自动生成 | 协议通知、适配器活动日志及 Bridge 工具卡片 |
| 从历史记录导入对话 | 不重放 | 不补造 | 可见对话文字 |

只连接到外部终端的活跃会话还走[单独的消息与回执路径](live-sessions.md)，不能据此推断终端内的工具事件进入了当前 DSH 会话。

## 两种容易混淆的订阅

- `tools/pre-execute`、`tools/execute`、`tools/post-execute` 与 `tools/result` 是工具执行管线的事件。前三者是中间件，允许参与策略判断或结果处理。工具被拒绝或取消时不一定经过全部阶段。
- `session/event` 是会话提交后的通知。`tool/call` 和 `tool/result` 是记录的类型。后者包含给模型的工具响应，不能把它当作任意 UI 活动的容器。它与复数的 `tools/result` 用途不同。

在 DSH 主会话正常运行的回合中，可以使用宿主的 `agent/status`、`agent/assistant-stream` 以及会话中的 `turn/start`、`assistant/message` 等。外部 CLI 内部的一次模型请求、一次子任务或一次文件写入不一定对应一个独立的 DSH 回合。

## 三条可追踪的证据

1. [Claude](../src/host/native/claude.ts#L283) 读取 tool_use 和 tool_result。[Codex](../src/host/native/codex.ts#L389) 处理 item/started、item/completed 等。两者当前在[原生会话实现](../src/host/native/session.ts#L116)中向宿主发送 ACP 更新。[资源采集](../src/host/bridge-resources.ts#L55)和[工具摘要](../src/host/tool-activity.ts#L58)按调用 ID 合并状态，当前连接最多保留 64 条摘要。另一路由适配器[写入活动日志](https://github.com/zaimokuza-yoshiteru/dsh-acp-adapter/blob/0c54bdfd998d1b3f076b973b3f303c6242a6ddc5/src/host/composition/turn-activities.ts#L149)。活动日志和 DSH 会话日志分别保存。
2. 核对打包前的 `lib/acp/lib/host/tools/bridge.js` 与[上游 MCP 调用](https://github.com/zaimokuza-yoshiteru/dsh-acp-adapter/blob/0c54bdfd998d1b3f076b973b3f303c6242a6ddc5/src/host/tools/bridge.ts#L1027)，调用 tools.execute 时传入 agent 和可选的 toolStep，未传 log。相比之下，本地依赖 `@deepseek-ai/dsh-agent-loop/lib/index.js:992–1002` 传入 log。宿主 `@deepseek-ai/dsh-tools/lib/types/batch.js:203–226` 仅在提供 log 时写入对应工具记录。个别工具另外产生的子调用记录不代表根调用已经成对提交。
3. [回环 MCP 测试](../test/acp-mcp-bridge.test.ts#L412)用 tools/result 监听器在结果返回前撤销授权。[原生协议测试](../test/native-direct.test.ts#L176)验证模拟 CLI 的审批、子会话归属和工具更新。[历史导入](../src/host/history.ts#L175)不伪造工具执行。

## 验证范围

加入监听插件后，以下命令在本地通过 32 项测试，未调用付费模型。

```sh
node --import tsx --test test/native-direct.test.ts test/management-integration.test.ts test/acp-mcp-bridge.test.ts test/native-turns.test.ts test/bridge-resources.test.ts test/acp-runtime-bridge.test.ts test/permissions.test.ts
```

另用本地 DSH 的 ToolExecutionPipeline 和 executeToolBatch 做对照，模拟事件接收器、会话存储及一个成功的工具。传入和省略 log 时均观察到四个工具管线事件，只有传入 log 时产生两次会话追加。此对照不覆盖完整 DSH Web 安装和实际第三方插件。

## 测试专用的事件监听插件

已在测试目录加入[只读监听插件](../test/fixtures/event-observer.ts)。[对照测试](../test/acp-mcp-bridge.test.ts#L251)在临时 Cordis 上下文加载它、DSH ToolsService 和 SessionStore，使用内存会话与本机 MCP 回环。直接调用传入 log 时收到两条会话记录和四个工具管线事件，经 MCP 回调时仅收到四个管线事件。它只使用 DSH 公开的订阅机制，不导入 Bridge 内部实现。它不进入正式安装包、插件市场或用户日常配置。测试结束后清理临时环境，成品检查确认只交付 Agent Bridge。

下一步将监听插件放入隔离的完整 DSH Web 环境，补测外部 CLI 自行执行和历史导入。验证开始、完成、拒绝、取消、异常、重连及去重。对同一次 MCP 调用，宿主执行与外部通知不能重复计数。对内核自带工具，核对实际执行方没有被更换，并明确记录普通 DSH 插件看不到的活动。

执行前拦截必须发生在工具运行前。只有收到执行后通知时，只能用于观测，不能声称已由 DSH 审批。若为外部活动提供额外的只读事件，应标记执行来源，限制公开数据，并明确老插件需要适配。不要为显示卡片向模型历史插入没有匹配请求的工具结果。
