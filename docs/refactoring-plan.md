# Agent Bridge 重构实施计划

设计与取舍见[单插件架构](architecture.md)、[交互决策](adr/0001-automatic-behavior.md)和[事件兼容性](dsh-events.md)。基线为 `012da16`。勾选表示已有可复查的实现和验证结果。

## 1　建立可回归的行为基线

- [x] 在隔离的 Cordis 环境加载[只读监听插件](../test/fixtures/event-observer.ts)。用同一工具分别走 DSH 直接调用和 MCP 回调，核对事件顺序、调用 ID 和会话日志。发布校验排除测试代码。
- [x] 本机运行 `pnpm check` 和 `pnpm pack:plugins`。186 项中 185 项通过、1 项 Windows 专属测试跳过。检查压缩包内 325 个文件，没有监听插件。该结果仅覆盖本次基线。
- [x] [Web 验收](../scripts/check-web.mjs)将首次启动和预置模拟内核分开。在临时 HOME 安装压缩包，指定隔离工作区，先不写入任何 Bridge 配置，验证管理页加载。分别使用空目录、可检测的模拟 CLI 和主动禁用后的重启场景。不得扫描用户日常账号或调用付费模型。
- [x] 在临时 DSH Web 环境独立安装[只读监听插件](../test/fixtures/web-observer.mjs)，核对模拟 Codex App Server 和 ACP 的回合、消息与内核工具事件。监听记录只含事件类型、状态和关联信息。
- [x] 在完整 Web 宿主中验证模拟 Stream JSON 的失败终态、真实 MCP 工具调用和历史导入。核对[实测事件矩阵](dsh-events.md#web-宿主实测)，检查历史预览和导入使用同一份本机配置。

阶段结束时保留各路径的实际事件矩阵。未触发的宿主事件要区分协议能力缺失和实现缺陷，避免把现有缺陷当作长期要求。

## 2　只保留一个插件身份

- [x] 给 `scripts/verify-plugins.mjs`、`scripts/verify-acp-settings.mjs` 和 `scripts/check-web.mjs` 增加目标行为用例，替换强制双入口的断言。验证只有一个 Loader 条目，设置读写校验身份与版本，密钥不回显。
- [x] 由 [Bridge 根入口](../src/host/bridge.ts)统一管理配置、Typert 注册、初始化和清理。逐个内核隔离错误，冲突时保留管理能力。清理独立适配器接管、特定版本改写和额外控制逻辑。
- [x] 同步修改 `plugins/agent-bridge/` 的清单和补丁、`src/client/bridge.tsx`、构建及打包脚本。插件设置跳转到同一管理页。删除公开协议子入口和历史别名，保留 DSH 必需的客户端入口及内部工作进程。
- [x] 清除本项目旧命名、迁移脚本和文档、示例与测试，保留第三方版权和来源声明。检查发布索引只描述一个产品，历史发布指针不重写。

验收全新安装、保存后重启、禁用再启用、冲突和卸载。检查提供方、表单、命令和监听器各注册一次，停用后无残留进程。对照安装包和源码检查旧身份是否归零。

## 3　收回源码，分离协议与事件

- [x] [纳入 ACP 源码](../vendor/acp/README.md)，构建时编译源码及样式，随运行时保留 worker 路径、NOTICE 和 LICENSE。
- [x] [构建脚本](../scripts/build-bridges.mjs)直接编译固定提交的 Claude 与 Codex ACP TypeScript 源码。pnpm 校验源码包并应用[源文件补丁](../patches)，保留[来源与修改说明](../NOTICE)。[成品检查](../scripts/pack-plugins.mjs)核对归档内的入口和许可文件。
- [x] 将会话、审批、取消、工具与子代理的共同语义集中处理。分别接入 ACP、Claude Stream JSON、Codex App Server。以 `src/host/native/`、`src/host/bridge-resources.ts` 和 `src/host/tool-activity.ts` 的现有行为为基线，验证[原生路径不依赖 ACP 进程和 SDK](../test/native-independent.test.ts)。
- [x] 内核自带工具优先，DSH 工具补充缺失能力。仅有可验证回执时关联同一次执行。只有真实执行前的决策点可以参与拦截，已发生的活动只供观察。保留终态未知的情况。

逐协议运行发送、流式输出、取消、恢复、审批、分支及子代理用例。对照阶段 1 的观察结果，说明每一项差异。新协议的能力声明只能覆盖已验证的行为。

## 4　统一配置和会话行为

- [x] 以 `src/shared/profiles.ts`、`src/host/managed-profiles.ts` 为起点，引入稳定配置身份。停止从提供方字符串推断账号、内核和能力。保留自定义启动配置及显式禁用选择。
- [x] 收拢 `manager-store.ts`、`manager.ts` 与配置编辑逻辑。插件配置负责账号引用、协议和默认选择，本机存储负责安装记录。凭据留在各自存储。默认模型由宿主管理。写入失败不发布未生效的选择。
- [x] 首次发现时按验证结果选择协议。已使用的会话保持协议。用 `src/host/threads.ts` 和内核切换用例验证默认账号、在途任务及原线程恢复。换号不批量改写会话或发送历史。
- [x] 交接仅传递允许的必要内容，检查来源、目标、方向、服务商和数据范围。支持单次授权、可撤销的持续授权和不带历史继续。测试失效、撤销、反向交接、断线及重复发送防护。

逐项通过[换号验收](architecture.md#换号验收)。同一份配置改名仍可恢复，删除重建不接管原线程。首次发现和后续重启均不恢复用户已禁用的配置。

## 5　成品验收

- [x] 在 [macOS、Linux、Windows](https://github.com/junyi-deep/dsh-agent-bridge/actions/runs/53009706404) 运行 `pnpm check` 和 `pnpm pack:plugins`。检查开发依赖、测试监听插件及旧入口均未进入成品。
- [x] 在 macOS 隔离 Web 环境验证本地压缩包安装、重启、停用、启用、卸载和重装。
- [x] 按[验证说明](verification.md)检查真实 Web 宿主下的键盘、悬停、模拟触屏、提示气泡及无障碍名称。另用[生命周期检查](../scripts/verify-lifecycle.mjs)验证损坏配置与注册冲突的隔离。
- [x] 更新[安装文档](../README.md)与[能力矩阵](dsh-events.md)，区分真实宿主、模拟内核和未覆盖场景。构建和验收不包含发布、推送或修改日常 DSH 配置。

每阶段独立保留可构建的变更。若验收出现重复派发、跨账号泄漏、权限绕过或重复工具执行，先回退引入问题的实现并补充回归测试。不要删用户会话或重置账号来消除失败。
