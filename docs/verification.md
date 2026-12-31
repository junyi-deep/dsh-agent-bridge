# 0.3.0 验证范围

## 实测与边界

| 入口 | 已验证 | 尚需独立验证 |
| --- | --- | --- |
| DSH 0.4.0-rc.1 Web | 临时 profile 安装预编译包，打开内核页，安装 Codex，选择 App Server，添加独立账号，诊断，切回默认账号，更新、卸载，检查键盘和悬浮气泡。用两个本地测试内核验证输入框切换、原线程续接、工具活动卡片和自动压缩 | 日常 Tauri 实例、触屏实机 |
| macOS arm64 | [隔离安装测试](../test/manager-real.test.ts)下载 Claude Code 2.1.358、Codex 0.180.0、OpenCode 1.19.6、Pi 1.12.0、agy 1.6.7，读取版本后卸载。真实 agy 完成 ACP v1 握手，离线状态为未登录 | Windows 和 Linux 下载与系统终端授权，Google 账号对话 |
| 原生直连 | [真实入口](../test/native-direct-live.test.ts)使用临时 HOME、回环模型与合成记录，在 Claude Code 与 Codex 上验证恢复、分支、MCP 工具授权、审批、调用与撤权 | 实际 OAuth、付费服务、各种模型的原生子代理和中断时序 |
| 账号与服务商 | 临时 Codex App Server 返回 Kimi 模型目录。合成凭据验证账号隔离、CC Switch 环境继承、过期请求拒绝 | 真实 Kimi 订阅、CC Switch 桌面应用切换 |
| 线程与权限 | [双适配器](../test/kernel-switch.test.ts)使用内存端点与临时 SQLite，验证切换、原线程恢复、事务回滚、审批与分支。另用[原生协议夹具](../test/native-direct.test.ts)测试取消和子代理 | 多个真实付费内核在同一生产项目的长对话 |

测试命令见[管理页](manager.md)、[原生直连](native-protocols.md)与[发布说明](releases.md)。常规测试不要求登录。公开索引升级验证使用独立目录，保留旧来源指针。

## 默认协议与能力对照

以 [dsh-third-kernel 0.5.1](https://github.com/hairyf/dsh-third-kernel) 的本机内核管理体验、[T3 Code 的跨内核接续](https://github.com/pingdotgg/t3code/blob/main/docs/user/portable-handoffs.md)为参照。Bridge 把安装、账号和诊断放在同一页，在会话中选择不同的提供方。每个提供方保留自己的线程。新提供方只在用户勾选后收到可见文字摘录。返回原线程时优先恢复原 ID。具体限制见[线程说明](threads.md)与[T3 会话能力对照](t3-session-comparison.md)。

Claude Code 和 Codex 的原生直连已通过真实 CLI 回环测试。子代理、部分审批与取消组合仍依赖协议夹具覆盖。现有配置默认继续走 ACP，使用者可在管理页单独添加原生提供方。Antigravity 直接使用 [Google 提供的 ACP 子命令](https://antigravity.google/docs/ide/extensions/acp/)。没有向不支持恢复或压缩的内核假定这些能力。

## 重跑浏览器检查

在安装 Chrome 的 macOS 开发机上，先构建并打包。另设临时目录安装测试依赖，保留仓库自身的依赖锁文件。

```sh
pnpm check
pnpm pack:plugins
deps="$(mktemp -d)"
npm install --prefix "$deps" @deepseek-ai/dsh@0.4.0-rc.1 playwright-core@1.66.1
pnpm test:web "$deps"
```

[浏览器检查](../scripts/check-web.mjs)使用新的临时 HOME 和 DSH Web profile，从压缩包安装插件，只配置两个本地测试内核。验证两个原生线程 ID 不同，返回第一次的内核后原 ID 保持不变。首轮只产生文字，后续轮次报告工具活动和上下文用量。脚本开启 80% 阈值并检查压缩发生一次。测试结束后自动关闭 Web 进程和浏览器，删除测试 profile。测试依赖可以复用。
