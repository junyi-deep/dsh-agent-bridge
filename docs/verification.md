# 验证范围

## 0.5.0 发布前验收

集成测试时的候选包仍标为 0.4.0，具体构建和覆盖范围见 [Q1–Q102 的分项证据、桌面对照与未验证项](acceptance/integration.md)和[评审修复复验](acceptance/review.md)。下文的历史版本记录仅适用于当时的包。

随后在 macOS 的 DSH Tauri 中发现 Codex 0.180.0 启动时可能在首次账号查询返回前发出更新通知。修复后，Bridge 在该情况下自动复核一次。身份不明确、账号或工作区变化、复核期间再次收到更新时仍中止连接。

本机修复候选包（SHA-256 前缀 `9e7a1d86fe07`）通过 Tauri 菜单重启 Harness 后自动回到工作区。Claude Code、Codex 和 OpenCode 显示可用，Codex 下拉列表列出 9 个模型。核对期间没有切换默认模型或发送消息。本次未复现历史白屏，原始原因仍未确定，尚未完成隔离桌面环境下的全部启动对照。

## 单插件验收

| 入口 | 运行环境与覆盖内容 | 边界 |
| --- | --- | --- |
| [DSH Web](../scripts/check-web.mjs) | macOS 上的 DSH 0.4.0-rc.1 和 Chrome。安装预编译压缩包，首次启动不预写 Bridge 配置。验证停用、启用、卸载、重装、设置分区及插件配置跳转、返回窗口后自动更新登录状态、重启后默认账号和禁用状态、模型选择、键盘与悬停气泡、模拟触屏直接操作 | 真实宿主，模拟 CLI。本次未核验 Tauri 外壳和触屏实机 |
| [Claude 和 Codex ACP](../scripts/verify-bridges.mjs) | `pnpm check` 通过标准输入输出与成品握手，模拟 Claude CLI 验证空闲时拒绝追加、资源字段过滤和 413 提示。构建后另跑 [`pnpm test:codex`](../scripts/check-codex.mjs)，用 Codex 0.180.0 验证空闲追加、资源上报、写锁、恢复和历史回放 | 真实 Codex 测试在 macOS arm64 上使用临时 HOME 和本地回环模型。Claude ACP 使用真实 SDK 和模拟 CLI。未调用付费模型 |
| [换号和会话](../test/kernel-switch.test.ts) | 临时 SQLite、模拟协议对端和宿主服务。100 条会话切换默认账号时不发送请求。分别检查默认账号不可用、在途任务、授权方向、撤销、回执丢失、原线程恢复和回滚 | 100 条会话在自动化测试中创建，Web 另行验证一条会话的连续换号 |
| [工具事件](dsh-events.md) | 独立 Web 监听插件检查三种协议的回合、消息和工具活动。Stream JSON 用例覆盖内核工具失败、MCP 回调及宿主执行关联。导入并重开历史摘录只提交一条记录 | 直接工具、撤权、拒绝、未知结果与恢复回放另用隔离服务验证。模拟 CLI 保留回执，真实客户端和其他插件可能不同 |
| [打包检查](../scripts/pack-plugins.mjs) | `pnpm check` 验证根入口、配置和生命周期。`pnpm pack:plugins` 核对 npm 归档清单、运行时入口和许可文件。CI 分别在 macOS、Linux、Windows 构建和测试 | 平台结果以对应提交的 CI 为准。市场检查验证公开索引中的已发布版本 |

## 0.4.0 发布验收

- [三个平台的检查](https://github.com/junyi-deep/dsh-agent-bridge/actions/runs/53009706404)均通过。macOS arm64 本机使用 Node 26.13.1 和 pnpm 12.6.0，225 项通过，跳过 1 项 Windows 专属检查。压缩包共 326 个文件。
- [DSH Web](../scripts/check-web.mjs) 在独立环境中验证同一会话连续换号、跨内核切换并恢复原线程、原生菜单的推理等级、上下文回退、自动压缩和历史导入。模拟 Codex 子代理返回消息后，展开详情可见回复。自定义 ACP 分别验证拒绝和允许一次，另检查引用面板与委派菜单。
- 本机 DSH Tauri 在首次重启 Harness 后出现白屏，完整退出并重新打开应用后恢复。核对已有 DSH 与 Claude Code 会话中的单一模型入口、推理等级、团队开关和内核上下文读数。未在日常账号发送消息。
- [原生直连测试](../test/native-direct-live.test.ts)使用真实 Claude Code 2.1.351、Codex 0.180.0 和回环模型。另跑 [Codex ACP](../scripts/check-codex.mjs) 与[隔离安装测试](../test/manager-real.test.ts)，后者验证 Claude Code 2.1.358、Codex 0.180.0、OpenCode 1.19.6、Pi 1.12.0、agy 1.6.7 的安装、版本和卸载。未验证各服务商的真实付费对话或所有第三方插件。

## 0.3.0 的实测与边界

以下为历史版本记录。当前版本的真实 CLI 测试需按下文链接单独运行。

| 入口 | 已验证 | 尚需独立验证 |
| --- | --- | --- |
| DSH 0.4.0-rc.1 Web | 临时 profile 安装预编译包，打开内核页，安装 Codex，选择 App Server，添加独立账号，诊断，切回默认账号，更新、卸载，检查键盘和悬浮气泡。用两个本地测试内核验证输入框切换、原线程续接、工具活动卡片和自动压缩 | 日常 Tauri 实例、触屏实机 |
| macOS arm64 | [隔离安装测试](../test/manager-real.test.ts)下载 Claude Code 2.1.358、Codex 0.180.0、OpenCode 1.19.6、Pi 1.12.0、agy 1.6.7，读取版本后卸载。真实 agy 完成 ACP v1 握手，离线状态为未登录 | Windows 和 Linux 下载与系统终端授权，Google 账号对话 |
| 原生直连 | [真实入口](../test/native-direct-live.test.ts)使用临时 HOME、回环模型与合成记录，在 Claude Code 与 Codex 上验证恢复、分支、MCP 工具授权、审批、调用与撤权 | 实际 OAuth、付费服务、各种模型的原生子代理和中断时序 |
| 账号与服务商 | 临时 Codex App Server 返回 Kimi 模型目录。合成凭据验证账号隔离、CC Switch 环境继承、过期请求拒绝 | 真实 Kimi 订阅、CC Switch 桌面应用切换 |
| 线程与权限 | [双适配器](../test/kernel-switch.test.ts)使用内存端点与临时 SQLite，验证切换、原线程恢复、事务回滚、审批与分支。另用[原生协议夹具](../test/native-direct.test.ts)测试取消和子代理 | 多个真实付费内核在同一生产项目的长对话 |

测试命令见[管理页](manager.md)、[原生直连](native-protocols.md)与[发布说明](releases.md)。常规测试不要求登录。市场安装验证使用独立目录，并核对完整来源指针。

## 默认协议与能力对照

以 [dsh-third-kernel 0.5.1](https://github.com/hairyf/dsh-third-kernel) 的本机内核管理体验、[T3 Code 的跨内核接续](https://github.com/pingdotgg/t3code/blob/main/docs/user/portable-handoffs.md)为参照。Bridge 把安装、账号和诊断放在同一页，在会话中选择不同的提供方。每个提供方保留自己的线程。跨内核切换时可勾选同步摘录。换号时按来源、目标、服务商和范围核对交接授权。返回原线程时优先恢复原 ID。具体限制见[线程说明](threads.md)与[T3 会话能力对照](t3-session-comparison.md)。

Claude Code 和 Codex 的原生直连已通过真实 CLI 回环测试。子代理、部分审批与取消组合仍依赖协议夹具覆盖。首次配置优先使用通过检查的原生连接，已有会话保留原协议。Antigravity 直接使用 [Google 提供的 ACP 子命令](https://antigravity.google/docs/ide/extensions/acp/)。没有向不支持恢复或压缩的内核假定这些能力。

## 重跑浏览器检查

在安装 Chrome 的 macOS 开发机上，先构建并打包。另设临时目录安装测试依赖，保留仓库自身的依赖锁文件。

```sh
pnpm check
pnpm pack:plugins
deps="$(mktemp -d)"
npm install --prefix "$deps" @deepseek-ai/dsh@0.4.0-rc.1 playwright-core@1.66.1
pnpm test:web "$deps"
for mode in interaction permission-reopen locale delivery coexist team restart approval; do
  pnpm test:web "$deps" "--$mode" || exit 1
done
pnpm test:web "$deps" --delivery --permission-stop
```

[浏览器检查](../scripts/check-web.mjs)使用临时 HOME 和 DSH Web profile。DSH 在 macOS 上通过系统查询“文稿”目录，脚本用宿主 `workspace-controller.documentsDirectory` 覆盖默认路径，并限制宿主访问日常目录。

1. 安装压缩包，隐藏日常 CLI，不预写内核配置。检查五种内核都显示安装操作。
2. 在临时目录添加模拟的 Codex、Claude Code 和 OpenCode 命令，另装[只读监听插件](../test/fixtures/web-observer.mjs)。从「设置 → Agent 内核」核对自动显示的登录状态，模拟外部退出、重新登录与窗口聚焦，确认没有发送模型请求。在管理页添加两个独立账号、选择 Alpha 并禁用 OpenCode。重启宿主，核对两项选择。
3. 在同一条会话从 Alpha 切到 Beta，不带历史继续。在设置中将默认账号切回 Alpha 并恢复原线程，检查交接内容和时间线后撤销授权。再次选择 Beta，验证不带历史继续时仍能恢复原线程。
4. 从 DSH 原生模型菜单切到新的 Claude Code 会话，选择推理等级并核对 CLI 实际收到的设置。[模拟 Stream JSON 对端](../test/fixtures/web-claude.mjs)报告内核命令失败，随后通过 MCP 调用一次宿主只读工具 `get_goal`。核对真实回执、管线次序及调用次数。
5. 在临时工作区生成包含工具输入和结果的 Claude 历史。预览只显示对话，导入后再次打开不触发新回合或工具执行。
6. 仅在临时配置中加入两个模拟 ACP 内核，验证原生菜单切换、取消后保留草稿、原线程恢复、活动卡片、80% 阈值自动压缩、编辑自定义配置和触摸操作。监听插件确认内核自带工具没有被记成宿主执行。
7. 从插件页停用并重新启用 Bridge。通过 `dsh plugin --profile web` 移除本地包并重新安装同一归档，分别重启，检查入口消失和恢复，保留已保存的配置。

各专项都从新安装开始。默认流程没有覆盖所有专项断言。

| 参数 | 增加的核对项 |
| --- | --- |
| `--interaction` | 固定标题与标签、工作区与账号选项宽度、设置草稿、历史筛选、失焦与返回、输入法、窄窗触摸、深浅主题、矮窗下长提示跨页定位与审查复选框对齐 |
| `--permission-reopen` | 核对会话上拉菜单、原生命令目录、重启后的单一入口、两层权限的取消与窄窗操作。可设置环境变量 `DSH_TEST_CLAUDE_STYLE_TGZ` 指向本地 Claude Style 0.24.0 安装包，额外检查主题兼容性 |
| `--locale` | 切换中文、英文和法语回退，检查菜单、气泡、草稿、错误与焦点 |
| `--delivery` | 登出时保留图片与草稿，停止后列出每条接收方，另一窗口编辑时清空确认失效，恢复时按原目标逐一发送 |
| `--delivery --permission-stop` | 用「停止任务后应用」收紧访问范围，恢复排队消息时验证真实请求中的限制 |
| `--approval` | 等待审批时重启服务，检查决策、请求数量与宿主队列取消记录。已知限制见[集成记录](acceptance/integration.md) |
| `--coexist` | 独立插件接管和交还模型及权限，卸载后历史可见，重装首发核对账号、权限、线程和请求次数 |
| `--team` | 重复委派、子代理收件、主模型汇总及跳转 |
| `--restart` | 在同一临时浏览器配置、同一 Web 地址核对服务重启与浏览器重开，详见[集成记录](acceptance/integration.md) |

脚本会关闭 Web 进程和浏览器，删除临时 profile。测试依赖可以复用。以上 Web 检查不使用真实内核、日常登录或付费模型。
