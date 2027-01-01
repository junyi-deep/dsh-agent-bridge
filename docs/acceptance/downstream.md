# Q40、Q41 下游插件联调（#18）

在 macOS、Node 26.13.1、DSH Web 0.4.0-rc.1、Chrome 与 Agent Bridge 0.4.0 上，使用三个已安装版本的发行文件。Web 配置、两条会话和工作区均为临时创建。DSH 使用本地测试模型，Bridge 使用模拟 Claude Code 进程。命令执行、文件修改、MCP、审批、插件接口与任务派发均实际运行。未接入外部模型或个人账号。结论限于这些版本和路径，未验证第三方插件在 Tauri 或真实 CLI 下的行为。

| 观察对象 | 实测结果 | 支持范围 |
| --- | --- | --- |
| dsh-context 0.103.0 | `/api/dsh-context/commands` 在 DSH 直接执行时返回两行 `bash`，逐项核对命令、退出码 0 和 7、完成和失败状态。起止时间与对应的 `job/settled` 一致。模拟内核执行同两条命令，返回 0 行。刷新重开后，两边计数和时间均未变化，没有重跑 | 支持 DSH 直接调用。内核命令、参数和耗时未统计 |
| dsh-rewind-plugin 0.30.3 | 同一轮内核直接写 `kernel.txt`，经 MCP 调用 DSH `read` 和 `write` 修改 `host.txt`。两个文件从 `before` 变为 `after`。`v1/preview` 只列出后者，按预览版本提交 `v1/commit` 的 `files` 模式后，仅后者恢复为 `before` | 支持本次 DSH 写入。未捕获内核写前内容，无法回滚该文件 |
| dsh-super-agent-team 0.14.1 | 通过 `remote.superAgentTeam.command` 派发 `review: check` 的任务，用 `snapshot` 核对。内核成功、失败、仅助手自述三个任务均回复 `PROOF42`，证据均为空，全部进入“缺少匹配的工具输出，需复核” | 缺证据时保留复核。无法自动采信内核成功 |
| 同一团队插件，DSH 直接执行对照 | `printf PROOF42` 成功后任务为 `done`。`printf PROOF42; exit 7` 也被判为 `done`，证据带有 `[exit code: 7]`，DSH 的 `tool/result` 返回 `isError: false` | **发现误通过**。此路径未经过 Bridge。命令返回非零与工具执行错误含义不同，不能仅凭输出包含目标文字验收 |

[只读接入说明](../dsh-events.md#恢复轨迹和接入现有插件)列出了第三方适配入口。统计插件可按会话和调用标识去重。摘要不含原始命令，不能据此补全命令级验证或构造写前快照。验收插件还需核实配对的命令、执行方、退出码及输出，证据不全时保留复核。未修改第三方包或 DSH，未补写模型历史。

## 复验

先按 [Web 验证](../verification.md) 准备依赖和待测归档。`packages` 指向直接包含上述三款插件目录的安装包父目录。[脚本](../../scripts/check-downstream.mjs)只将指定版本的发行文件打入临时包，退出时清理。macOS 外层隔离下无法嵌套命令沙箱，因此仅在测试界面分别批准上述两条固定命令一次。不保存长期权限。输出中的 `LIMIT` 表示复现了第三方限制。

```sh
pnpm test:web "$deps" --downstream "$packages"
```
