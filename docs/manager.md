# 管理本机内核

在 DSH「设置 → Agent 内核」展开 Claude Code、Codex、OpenCode、Pi 或 Antigravity。管理操作由当前 DSH 宿主的所有者发起。在远程工作区使用时，安装目录、登录窗口和网络检查都在宿主机器上。

## 安装、更新和卸载

1. 已经可用的 CLI 会显示为「外部安装」。Bridge 只使用它，更新与卸载仍由原安装工具负责。
2. 首次发现时，每个内核独立检查版本、登录和连接。验证通过后自动接入，保留 DSH 的默认模型与已有连接。缺少 CLI 时点击「安装」。在「内核设置」中可以禁用或移除配置。重新启动不会自动恢复已禁用或移除的配置。
3. 先结束正在运行的回合和审批，再更新或卸载。更新会先在新目录检查版本和连接能力。验证失败或更新期间检测到内核重新开始工作时，保留正在使用的版本。更新成功后可回退一版。托管凭据有效但程序缺失时，点击「修复托管程序」。
4. 卸载需再次确认。只清理带有该内核安装凭据、路径与记录相符的托管程序目录。登录信息、会话绑定、账号目录、项目和历史均保留。若发现损坏的凭据或重定向的目录，Bridge 会停止操作。卸载后发现同名外部程序时，需要用户再次确认才能使用。

| 内核 | 托管来源 | 登录与状态 |
| --- | --- | --- |
| Claude Code | npm 的 `@anthropic-ai/claude-code-<平台>` | 登录打开 `claude auth login`，状态取自 `claude auth status --json` |
| Codex | npm 的 `@openai/codex` 及对应平台二进制 | 使用 `codex login` 与 `codex login status` |
| OpenCode | npm 的 `opencode-<平台>` | 在系统终端选择服务商并登录，状态取自 `opencode auth list` |
| Pi | npm 的 `@earendil-works/pi-coding-agent` | 系统终端打开 Pi，在其中输入 `/login`。状态仅检查凭据文件或常见密钥环境变量是否存在 |
| Antigravity | [Google 官方安装器](https://antigravity.google/docs/getting-started/?tab=cli)使用的发行清单 | 使用 [agy login 与 agy login --status](https://antigravity.google/docs/install/?tab=cli) |

支持 macOS、Windows、Linux 的 x64 和 arm64，实际可用性取决于发行方提供的平台包。前四种内核需要宿主提供 npm 或 pnpm。Bridge 按固定包名获取最新版本，禁止安装脚本，不修改全局包。Pi 运行时需要 Node.js。Antigravity 使用 HTTPS 获取平台清单，仅读取 Google Cloud Storage 的固定官方路径，逐字节计算并核对清单提供的 SHA-512。macOS 和 Linux 使用系统 tar 提取指定程序。Linux 需要 glibc。安装过程不会执行下载的安装脚本或修改 shell 启动文件。

## 登录、诊断和重试

- 打开内核设置时，Bridge 并行检查已安装内核的当前账号。添加或切换账号、完成安装后也会自动检查。检查期间仍可切换账号，无需手动刷新。
- 显示「待登录」时点击「登录」，在宿主浏览器或终端完成授权。返回 DSH 内核设置时会自动更新登录状态。macOS 首次打开终端可能需要系统自动化权限。
- 「已配置」说明本地检测到相关配置，不代表凭据有效或有剩余额度。CLI 没有提供可识别的结果时显示「状态未知」。自动检查不会启动交互式登录、发送模型消息或执行网络诊断。
- 「网络诊断」向预设的官方站点发送不含凭据的 HTTPS HEAD 请求，分别报告域名解析、证书、连接或代理异常。HTTP 401 仍表示站点可达。自定义服务商或 CC Switch 的实际链路还需用「重试连接」检查对应模型列表。
- 检查失败后可以重试原操作。连接重试不会重放历史消息、转发命令输出或替用户发送模型请求。

## 独立账号和服务商

展开 Claude Code 或 Codex，点击「添加账号」，选择来源并填写名称。「仅添加并登录」保留当前默认账号。「登录后设为默认」在登录和连接验证通过后切换。取消或失败时，仍可在高级管理中检查并继续登录备用账号。选择其他默认账号后，已开始的任务不受影响。换号和交接授权见[会话说明](threads.md)。

在「高级诊断与账号管理」中可为新配置指定连接协议、单独检查或重命名账号、编辑 Kimi 来源或移除非默认账号。改名保留会话绑定。移除账号会删除它的所有协议配置，保留登录目录和 DSH 历史。重新添加同名账号会建立新的身份。若多个管理页面同时编辑，旧页面会拒绝覆盖更新，请核对当前选择后重试。

| 来源 | 配置方式 |
| --- | --- |
| 本机默认 | 继承已有 CLI 配置和登录信息 |
| 独立登录 | 建立独立的 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME`，可先登录再切换 |
| Kimi Code | 可选国内或国际端点，默认模型 `k3.2-flash`。按订阅权限选择适用模型 |
| CC Switch | 由 [CC Switch](https://github.com/farion1231/cc-switch/blob/main/docs/user-manual/en/2-providers/2.2-switch.md) 控制本机服务商。Bridge 启动进程时清除冲突的服务商环境变量，跟随 CLI 配置，不读取或复制 CC Switch 数据库 |

Kimi 账号只填写环境变量**名称**，例如 `KIMI_API_KEY` 或 `KIMI_WORK_API_KEY`。不要在表单中输入密钥。宿主与内核子进程都需能读取指定变量。若宿主过滤该变量，可在独立账号目录中自行创建仅本人可读的 `kimi.key`，内容为一行密钥。macOS 和 Linux 可设置权限为 `0600`。Bridge 不会将其内容写入管理记录、命令参数或客户端响应。

[Claude Code 的 Kimi 配置](https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html)在子进程中设置 Anthropic 兼容端点和分档模型。[Codex 的 Kimi 配置](https://www.kimi.com/code/docs/en/third-party-tools/codex.html)在新账号目录生成引用环境变量的 `config.toml` 和 `models.json`，通过 Responses API 工作。两种方式都保留本机默认配置文件。编辑 Kimi 来源时，先在新目录使用宿主环境变量验证模型。保存后保留原目录和用户编辑，旧会话需要重新核对接收方。

登录检查可取得账号标识时，Bridge 保存按内核和账号区分的摘要。续期后标识相同则保留绑定。若标识变化，或成功登录后原有标识消失，历史交接和高权限需重新确认。使用系统凭据库、密钥或外部服务商时，内核可能不提供可比较的账号标识。在外部换号后，请在高级管理中选择「已在外部换号」。

## 自定义 ACP 内核

在「内核设置」中点击「添加自定义 ACP」，填写显示名称和启动命令。启动参数每行一个。保存前核对启动目标。裸命令 `codex-acp`、`claude-agent-acp`、`pi-acp` 使用内置适配器，同名外部程序请填写完整路径。每项支持检查、停用、恢复和移除。只改名称会保留绑定。更换程序或参数会停用原项并建立新连接，原环境变量和授权不会转交。仅使用可信的本机命令，请勿将密钥填入启动参数。

## 数据位置

- macOS / Linux 的管理根目录是 `~/.local/share/dsh-agent-bridge`，Windows 使用 `%LOCALAPPDATA%\dsh-agent-bridge`。
- `cli/<内核>/<安装 ID>/` 存放托管程序，`accounts/<内核>-<账号 ID>/` 保存独立 CLI 账号配置和历史。管理根目录下的 `<内核>.json` 只记录托管安装标识、版本和记录修订号。
- 账号引用、默认账号、协议和启动选项由 Agent Bridge 插件设置保存。默认模型由 DSH 保存。原生线程绑定跟随会话。
- 这些目录不属于项目仓库。请勿将账号目录、登录文件和私有密钥提交到 Git。

## 隔离验证

默认测试用临时目录、模拟命令和模拟网络验证安装保护、升级回滚、登录取消、状态脱敏、诊断重试、账号隔离、目录重定向与校验失败。可在已安装项目依赖的环境中显式运行真实入口测试。此测试下载发行包，建议预留至少 2 GB 临时磁盘空间。

```sh
DSH_BRIDGE_REAL_INSTALL=1 node --import tsx --test test/manager-real.test.ts
```

将值设为 `agy` 可只检查 Antigravity。测试创建临时 HOME 和软件源缓存，检查安装、版本和卸载。Codex 使用测试密钥读取隔离的模型目录。Antigravity 只进行 ACP 初始化，macOS 额外在禁止网络与钥匙串访问的沙箱中验证未登录状态。测试不发送模型消息或发起真实登录。
