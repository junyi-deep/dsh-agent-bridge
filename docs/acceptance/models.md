# 模型选择验收（#6）

测试环境为 macOS、DSH 0.4.0-rc.1。Web 使用隔离的临时配置和模拟外部内核。未接入真实账号，未改动官方 DSH。

| 决定 | 已核对的行为与证据 |
| --- | --- |
| Q1–3、Q7–8 | `test/kernels.test.ts` 覆盖同账号重叠与独有模型、当前连接优先、独立自定义名称和中英文提示。`test/history.test.ts` 核对历史按模型重新预览并保留真实接收方。Web 检查内核设置、选择器、无障碍名称与账号交接文字，内置连接细节留在高级诊断。默认接入探测另见 #7。 |
| Q9–10、Q14 | 默认模型设置不按目录顺序猜测。Kimi 显示配置目标并保留档位。Web 通过点击、搜索 Enter 和 Tab 选择 Codex，模拟内核首轮收到 web-fast，切换账号再返回后在同一线程收到 web-large。Claude 首轮之后调整推理等级未改变 DSH 默认模型设置。 |
| Q11–13、Q15–16 | `test/kernel-switch.test.ts` 验证恢复绑定后应用明确选择，无法原地切换时保留原选择，型号下架时拒绝发送，任务中阻止切换，按方向撤销摘录授权。歧义线程仅提供可转交的用户文字片段、时间和模型。`test/threads.test.ts` 核对新建空白会话不携带父会话。 |
| Q17–18 | `test/session-submission.test.ts` 覆盖草稿、附件、重选已勾选项和发送失败。`test/native-direct.test.ts` 的模拟 Codex 先返回目录错误，再分页返回模型。目录不全时保留同配置的显示副本并标记，主菜单限次重试，提交前校验。 |

`pnpm check` 和 `pnpm test:web <隔离的 DSH 安装目录>` 已通过。最后补充的已勾选项捕获、成员菜单合组和无法原地切换时的替代路径仅验证类型、构建和单测。未做桌面、真实 CLI、并排多窗口和跨团队成员的端到端验收。

**待讨论的宿主边界**　DSH 0.4.0-rc.1 的 `/model` 在 `dsh-client-ui-model-selection/src/client/index.ts` 直接读取目录并调用 `directory.select`，未经过插件组合的原生模型按钮。宿主 `dsh-api-session-controller/src/commands.ts` 还会保存默认选择。该命令可能显示多条连接并更改新会话默认值。现有公开按钮扩展无法覆盖此入口，需单独讨论宿主支持。原生按钮的结果不外推到该命令。
