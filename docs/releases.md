# 从源码发布

1. 在干净的 main 工作区运行 `git fetch origin`。同步根目录和 `plugins/agent-bridge/package.json` 的版本，版本必须递增。提交源码。
2. 使用 Node 26 和 pnpm 12.6.0，运行 `pnpm install --frozen-lockfile`、`pnpm check`、`pnpm pack:plugins`。核对打包清单、授权与 UI。CI 在三个系统运行相同的构建与测试。
3. 运行 `node scripts/prepare-dist.mjs`。它只在本地生成 dist 分支和修改 index.json。发布目录仅含 `agent-bridge/`，不含源码仓库、安装脚本、测试和开发依赖。核对 `git ls-tree -r dist` 和 `git diff -- index.json`。不可重定向已发布的版本。
4. 运行 `git push origin dist`，从新 Git 地址在临时 profile 运行 `pnpm test:market`。核对安装源中的完整 SHA 和 `&path:/agent-bridge`，检查旧版更新、卸载和重装。
5. 确认包可用后，提交 index.json，推送 main。在对应源码提交打 `agent-bridge-v<版本>` 标签。若预编译内容必须更改，重新增加版本，不覆盖历史标签或提交。

源码测试使用合成目录和回环服务。运行真实 CLI 用例前另设临时 HOME、CODEX_HOME、CLAUDE_CONFIG_DIR，避免继承真实凭据。可选的 `pnpm test:codex` 需要本机 Codex，它会启动回环模型服务。不要对运行中的日常 profile 运行迁移。
