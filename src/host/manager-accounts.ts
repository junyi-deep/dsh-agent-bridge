import type { Selection as State } from './kernel-config.ts'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Account, KernelId, ManagerRequest } from '../shared/manager.ts'
import { directory, ManagerError, ownedFile } from './manager-store.ts'

export function kimiBase(account: Account) {
  if (account.provider === 'kimi') return 'https://api.kimi.com/coding/'
  if (account.provider === 'kimi-global') return 'https://api.kimi.ai/coding/'
}

function home(root: string, kernel: KernelId, id: string, create = false) {
  const parent = join(root, 'accounts')
  const path = join(parent, kernel + '-' + id)
  if (!directory(root, create) || !directory(parent, create)) throw new ManagerError('账户目录不可用。')
  if (create) mkdirSync(path, { mode: 0o700 })
  if (!directory(path)) throw new ManagerError('未找到原账户目录，请检查配置。')
  return path
}

// Codex needs its own provider record. Generate one only at account creation,
// in a brand-new account directory, never patch the user's default config.
function setupCodex(path: string, account: Account) {
  const base = kimiBase(account)
  if (!base) return
  const model = account.model!
  const catalog = join(path, 'models.json')
  const context = model === 'k3.2-flash' || model === 'kimi-for-coding' ? 1048576 : 262144
  const descriptor = {
    slug: model,
    display_name: 'Kimi · ' + model,
    description: 'Kimi Code',
    visibility: 'list',
    supported_in_api: true,
    priority: 0,
    shell_type: 'shell_command',
    default_reasoning_level: 'high',
    supported_reasoning_levels: ['low', 'high', 'max'].map((effort) => ({ effort, description: effort })),
    default_reasoning_summary: 'none',
    supports_reasoning_summaries: true,
    support_verbosity: false,
    base_instructions: '',
    apply_patch_tool_type: 'freeform',
    truncation_policy: { mode: 'bytes', limit: 10000 },
    context_window: context,
    max_context_window: context,
    effective_context_window_percent: 95,
    supports_parallel_tool_calls: true,
    experimental_supported_tools: [],
    input_modalities: ['text', 'image'],
  }
  const toml = [
    'model = ' + JSON.stringify(model),
    'model_provider = "kimi"',
    'model_catalog_json = ' + JSON.stringify(catalog),
    '[model_providers.kimi]',
    'name = "Kimi Code"',
    'wire_api = "responses"',
    'base_url = ' + JSON.stringify(base + 'v1'),
    'env_key = "KIMI_API_KEY"',
    '',
  ].join('\n')
  const options = { flag: 'wx', mode: 0o600 }
  writeFileSync(catalog, JSON.stringify({ models: [descriptor] }), options)
  writeFileSync(join(path, 'config.toml'), toml, options)
}

export function prepareSource(
  root: string,
  kernel: KernelId,
  previous: Account,
  model: string,
  keyEnv: string,
) {
  if (!kimiBase(previous)) throw new ManagerError('只支持编辑 Kimi 模型与密钥来源。')
  const account = { ...previous, id: randomUUID(), model, keyEnv }
  const path = home(root, kernel, account.id, true)
  if (kernel === 'codex') setupCodex(path, account)
  return account
}

type Edit = Extract<ManagerRequest, { action: 'add' | 'route' | 'select' }>
export function edit(root: string, q: Edit, state: State) {
  if (q.action === 'route') state.route = q.route
  else if (q.action === 'add') {
    if (state.accounts.length >= 32 || state.accounts.some((a) => a.label === q.label))
      throw new ManagerError('账户名重复或数量已达上限。')
    const account: Account = { id: randomUUID(), provider: q.provider, label: q.label }
    if (kimiBase(account)) {
      account.keyEnv = q.keyEnv ?? 'KIMI_API_KEY'
      account.model = q.model ?? 'k3.2-flash'
    }
    if (account.provider !== 'cc-switch') {
      const path = home(root, q.kernel, account.id, true)
      if (q.kernel === 'codex') setupCodex(path, account)
    }
    state.accounts.push(account)
    return account.id
  } else {
    resolveAccount(state, q.id)
    state.active = q.id
  }
}

function resolveAccount(state: State, id: string) {
  const account = state.accounts.find((a) => a.id === id)
  if (!account) throw new ManagerError('原账户不可用，已停止切换以保护会话。')
  return account
}

export function accountRuntime(kernel: KernelId, root: string, state: State, id = state.active) {
  const account = resolveAccount(state, id)
  const env: Record<string, string> = {}
  if (account.provider !== 'default' && account.provider !== 'cc-switch') {
    const path = home(root, kernel, account.id)
    if (kernel === 'codex') env.CODEX_HOME = path
    else if (kernel === 'claude') {
      env.CLAUDE_CONFIG_DIR = path
      const base = kimiBase(account)
      if (base) {
        env.ANTHROPIC_BASE_URL = base
        env.ANTHROPIC_MODEL = account.model!
        for (const tier of ['FABLE', 'OPUS', 'SONNET', 'HAIKU'])
          env['ANTHROPIC_DEFAULT_' + tier + '_MODEL'] = account.model!
      }
    }
  }
  return { active: id, route: state.route, env, provider: account.provider, keyEnv: account.keyEnv }
}

export const providerEnvironment =
  /^(ANTHROPIC_|CLAUDE_CODE_(?:OAUTH|USE_|ACCESS_TOKEN|API_KEY)|OPENAI_|CODEX_(?:API_KEY|ACCESS_TOKEN|AUTH|BASE_URL)|KIMI_(?:[A-Z0-9_]+_)?API_KEY$)/i

// Called on a child environment, never the DSH host. Never publish secrets in
// the runtime descriptor, the account index, a probe, a command line or RPC.
export function applyKernelEnvironment(
  kernel: KernelId,
  runtime: ReturnType<typeof accountRuntime>,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (runtime.provider === 'default') return
  const keyName = runtime.keyEnv
  const token = keyName && env[keyName]
  for (const key of Object.keys(env)) if (providerEnvironment.test(key)) delete env[key]
  Object.assign(env, runtime.env)
  if (runtime.provider === 'kimi' || runtime.provider === 'kimi-global') {
    const path = runtime.env.CLAUDE_CONFIG_DIR ?? runtime.env.CODEX_HOME
    const key = token?.trim() || (path && ownedFile(join(path, 'kimi.key'), 4096, true)?.trim())
    if (!key || /\s/.test(key))
      throw new ManagerError('未找到有效的 Kimi 密钥，请检查环境变量或账户目录中的 kimi.key。')
    env[kernel === 'codex' ? 'KIMI_API_KEY' : 'ANTHROPIC_API_KEY'] = key
  }
}
