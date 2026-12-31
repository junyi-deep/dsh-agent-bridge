# Agent Market 可选联动

Market 和 Bridge 可独立安装、停用和升级。客户端使用 DSH Cordis 的可选服务。无需导入 Bridge、声明硬依赖、注册重复 RPC 或读取本地配置。宿主的 `agentBridgeV1` 继续用于会话能力核验，不能向客户端转发它。

## 客户端接口

已有的 `agentBridgeNavigation.open('settings' | 'history')` 保持兼容。0.3.0 起另提供客户端服务 `agentBridgeMarketV1`。迁移基线 0.2.1 仅提供导航，请按运行时能力检测。

```ts
type Kernel = 'claude' | 'codex' | 'opencode' | 'pi' | 'agy'
interface MarketBridge {
  readonly version: 1
  status(): Promise<ReadonlyArray<{
    kernel: Kernel
    installation: 'managed' | 'external' | 'missing'
    route: 'acp' | 'native'
    auth: 'unknown' | 'signed-in' | 'signed-out' | 'configured'
    busy: boolean
  }>>
  open(page?: 'settings' | 'history'): void
  refresh(): Promise<void>
}
```

`status()` 只返回上述字段，不含账号标识、凭据、路径、命令、输出、会话或工具内容。未知状态不表示已登录。没有所有者权限、已卸载或断线时允许调用失败。刷新重新扫描本机 CLI，清除命令与技能预览缓存并更新打开的内核设置页，不修改授权，不自动重启现有会话，不发起安装或登录。正在使用的资源以对应内核重新加载后的报告为准。

## 接入示例

```ts
// 使用局部结构类型，避免把可选插件变为编译依赖。
const read = (key: string) => ctx.get(key as never, false) as unknown
const market = () => {
  const api = read('agentBridgeMarketV1') as MarketBridge | undefined
  return api?.version === 1 ? api : undefined
}
function openKernels() {
  const api = market()
  if (api) return api.open('settings')
  const nav = read('agentBridgeNavigation') as { open(p: 'settings'): void } | undefined
  nav?.open('settings')
}
const rows = await market()?.status().catch(() => undefined)
// 在 Market 成功写入资源之后调用一次。失败不应回滚 Market 的操作。
await market()?.refresh().catch(() => undefined)
```

要随插件加载或卸载显示入口，可用 `ctx.inject(['agentBridgeMarketV1'], scope => { … })`，在 scope 销毁时清理视图和订阅。不要长期缓存服务实例。没有服务时隐藏联动操作即可。
