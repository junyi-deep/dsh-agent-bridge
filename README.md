# DSH Agent Bridge

在 DSH 的原生会话中使用 Claude Code、Codex、OpenCode、Pi 和 Antigravity。可独立安装，无需安装 Team 或单独安装 ACP 适配器。

## 开始使用

1. 在 DSH「插件 → 发现」添加 `https://github.com/junyi-deep/dsh-agent-bridge`，安装 Agent Bridge。旧来源用户请先核对[迁移说明](docs/migration.md)。
2. 打开「Agent 内核」，展开对应行。已安装的 CLI 可以直接使用。缺少 CLI 时，点击「安装」，再按提示登录。托管程序可在这里更新和卸载，外部安装仍由原工具维护。
3. 选择账号和协议。Claude Code 和 Codex 默认使用 ACP，也可以分别启用 Stream JSON 和 App Server。原生直连和每个新增账号都使用单独的配置。Antigravity 使用官方 `agy acp --stdio`。
4. 在会话的模型列表中选择对应配置。需要改动后续新会话的默认选项时，到「内核设置」中保存默认内核和模型。

使用独立登录、Kimi Code 或 CC Switch 时，请查看[账号管理与网络诊断](docs/manager.md)。直连的权限、工具和恢复能力见[原生协议说明](docs/native-protocols.md)。

本版支持 DSH 0.4.0-rc.1 至 0.4.x，内置 ACP Adapter 0.4.0-rc.1.4。使用 DSH 0.3.x 时请选择 Bridge 0.1.1。

## 在会话中工作

Claude Code 在当前模型步骤中使用 DSH 为该会话开放的工具。例如，给当前会话授权知识库后，下一次提问可以检索和读取授权资料。撤权后旧工具不能继续读取，已经进入对话的内容仍会留在历史记录中。独立安装的上游适配器接管注册时，由该适配器控制工具转发。

在新会话选择内核和模型。输入 `/` 搜索该内核提供的命令。原生工具权限仍由所选内核和宿主控制。等待回合和审批结束，在内核选择器里点击「在此切换」。同一条 DSH 会话可保存多条原生线程，切回原配置时点击「返回原线程」。向新内核同步文字摘录需要主动勾选。详见[切换、关联分支与跨项目协作](docs/threads.md)。

发送首条消息后，点击输入框旁的叠层图标「原生会话」。

- **活动**显示上下文占用、工具活动卡片和子代理进度。卡片按调用合并状态，展开可查看耗时、文件名、变更行数或退出码，具体字段取决于内核上报。展开子代理可看消息和工具活动。在父会话处理权限请求。仅当子代理允许取消时才显示停止按钮，结果以原生回执为准。任务完成后可跳到 DSH 的只读子代理记录。
- **上下文预算**显示当前连接报告的剩余用量。自动压缩默认关闭。内核报告用量并提供 `/compact` 时，可按会话和内核选择 70%、80% 或 90%。达到阈值后会在普通回合结束且无待办时提交一次，可能消耗模型额度。
- **资源**列出当前连接报告的技能、MCP 和角色。Claude Code 的 Hooks 只显示运行中观察到的事件。压缩按钮仅在内核公布 `/compact` 时可用。
- **原生记录**只读同步 Claude Code 和 Codex 的可见文字。选中已完成的回复可创建原生分支，第一次发送时从选定位置继续。回到旧回复会保留原会话，不撤销文件修改。

从「Agent 内核 → 历史会话」查找本机记录。对可核验的 Claude Code 和 Codex 本机默认目录，选择「续接原会话」后，首次发送将恢复原 ID。「复制摘录」在新会话中使用预览文字。请先关闭仍占用原会话的客户端。切勿在两个客户端并发写入同一会话。

给一个正在运行的本机 Claude Code 或 Codex 会话发消息时，在输入框开头输入 `@`，从「发消息给本机活跃会话」选择收件人。回复显示在输入框上方。详见[本机会话说明](docs/live-sessions.md)。

从包含 ACP 的旧版 Super Agent Team 升级时，请先阅读 [迁移说明](docs/migration.md)。切勿在等待回复、工具审批或执行任务时迁移。

通过 ACP 恢复已绑定的 Codex 线程时，需要原生写锁。如果其他客户端仍占用线程，在那里关闭该会话，回到 DSH 重连。看到“本条消息未发送”时可手动重发。若结果未知，请先核对原会话和执行结果。Bridge 不会争抢写锁、替你切换服务商或重放未确认的操作。

## 版本和开发

市场索引固定到 dist 分支的预编译包。0.2.0 及之前的 Git 地址保持不变。0.2.1 是独立迁移基线，以上管理、原生直连和同会话多内核功能自 0.3.0 提供。

本仓以发布源码 `c2a50e20deb7ebc965d4a34de315aa3baf7fd056` 为迁移基线，单独维护 Bridge。保留插件、sat-acp、dsh-acp 和 super_agent_threads 标识。源码根目录是开发工作区。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm pack:plugins
```

可用 Node 26 和 pnpm 12.6.0 构建。产物在 `dist/agent-bridge`。另见[发布流程](docs/releases.md)、[Market 可选接口](docs/market-integration.md)和[许可声明](NOTICE)。

- [历史导入与原生恢复](docs/session-import.md)
- [会话引用、委派、交接与分支](docs/threads.md)
- [验证范围与版本对照](docs/verification.md)
- [与 T3 Code 的会话能力对照](docs/t3-session-comparison.md)
- [初始配置样例](examples/cordis.patch.yml)仅供核对，已有配置请保留原 ID 和内容。[Claude 旧版回执补丁](examples/patches/claude-handback.patch)仅供追溯，当前构建已处理此问题，无需修改安装目录。
