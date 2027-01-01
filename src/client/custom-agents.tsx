import { useText } from './i18n.tsx'
import { DiagnosticSummary } from './diagnostic-summary.tsx'
import { useState, useSyncExternalStore } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { CredentialScanner } from '@deepseek-ai/dsh-util-text-secrets'
import { validExecutableCommand, ACP_AGENT_ID_PATTERN } from '../../vendor/acp/src/contract/agent-config.ts'
import type { ManagerRow, ManagerView } from '../shared/manager.ts'
import { Action } from './action.tsx'
import { bundledCommands } from '../shared/kernel-engine.ts'
import { names } from '../shared/schema.ts'
import { diagnostics, healthStatus, type Health } from './kernels.ts'
import { Glyph } from './glyph.tsx'

type Launch = { disabled?: boolean; name: string; command: string; args: string[] }
export type AgentForm = ConfigForm<{ agents?: Record<string, Launch> }>
type Draft = Launch & { id: string; revision: number; create: boolean }

function sensitive({ name, command, args }: Launch) {
  const text = [name, command, ...args].join('\n')
  return (
    new CredentialScanner().find(text, 0) ||
    /(?:^|\s)(?:--?(?:api[-_]?key|token|password|secret|authorization)(?:=|\s)|sk-)/i.test(text)
  )
}

// Send only changed fields. The settings mirror deliberately omits saved
// environment values, and replacing an agent object would erase those values.
export function CustomAgents({
  form,
  rows,
  disabledCustom,
  toggle,
  agents,
  refresh,
}: {
  form: AgentForm
  rows: ManagerRow[]
  disabledCustom: NonNullable<ManagerView['disabledCustom']>
  toggle: (id: string, enabled: boolean) => Promise<void>
  agents?: Health[]
  refresh: (id?: string) => void
}) {
  const tr = useText()
  const { value, revision, writable } = useSyncExternalStore(
    (fn) => form.subscribe(fn),
    () => form.getSnapshot(),
  )
  const [draft, edit] = useState<Draft>()
  const [target, setTarget] = useState('')
  const [argsText, setArgsText] = useState('')
  const bundled = Object.hasOwn(bundledCommands, target)
    ? bundledCommands[target as keyof typeof bundledCommands]
    : undefined
  const replacing = draft && !draft.create && (target !== draft.command || argsText !== draft.args.join('\n'))
  const [removing, confirm] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const managed = new Set(rows.flatMap((row) => row.profiles?.map((p) => p.id) ?? []))
  // The host removes an inactive program from the runtime projection.
  // Keep it manageable using its public label until the launch fields return.
  const custom = new Map(
    Object.entries(value?.agents ?? {}).filter(([id]) => !managed.has(id) && ACP_AGENT_ID_PATTERN.test(id)),
  )
  for (const { id, name } of disabledCustom)
    custom.set(id, { ...(custom.get(id) ?? { name, command: '', args: [] }), disabled: true })
  const disabled = busy || !writable || revision === undefined
  async function commit(ops: Parameters<AgentForm['mutate']>[0], expected: number, id?: string) {
    if (disabled) return
    setBusy(true)
    report('')
    try {
      if (!(await form.mutate(ops, expected))) {
        report('保存失败。配置可能已变更，请核对最新设置并重新编辑。')
        return
      }
      confirm(undefined)
      edit(undefined)
      refresh(id)
    } catch {
      report('未收到保存结果，请刷新并核对配置。')
    } finally {
      setBusy(false)
    }
  }
  function begin(id?: string, agent?: Launch) {
    if (disabled) return
    confirm(undefined)
    report('')
    setTarget(agent?.command ?? '')
    setArgsText(agent?.args?.join('\n') ?? '')
    edit({
      id: id ?? 'custom-' + crypto.randomUUID(),
      revision,
      create: !id,
      name: agent?.name ?? '',
      command: agent?.command ?? '',
      args: agent?.args ?? [],
    })
  }
  return (
    <>
      <div className="sab-health-heading">
        <h3>{tr('自定义 ACP')}</h3>
        <Action
          type="button"
          title={tr('指定可执行文件和启动参数，接入自定义 ACP 内核')}
          disabled={disabled || !!draft}
          disabledReason={draft ? tr('请先结束当前编辑') : !writable ? tr('当前设置只读') : undefined}
          onClick={() => begin()}
        >
          <Glyph name="plus" />
          {tr('添加自定义 ACP')}
        </Action>
      </div>
      <p>
        {tr('这里接入由宿主启动的自定义程序。内核账号在对应内核下管理，普通 API 模型在 DSH 服务商中管理。')}
      </p>
      {[...custom].map(([id, agent]) => {
        const status = agents?.find((a) => a.id === id)
        return (
          <article key={id} className="sab-inline sab-custom">
            <strong>{agent.name}</strong>
            <span>{agent.disabled ? tr('已停用') : status ? healthStatus(status, tr) : tr('待检查')}</span>
            <span className="sab-spacer" />
            {removing === id ? (
              <>
                <span>{tr('移除后无法恢复原绑定。保留 DSH 会话历史。')}</span>
                <Action
                  type="button"
                  title={tr('移除 {0} 的启动配置', agent.name)}
                  className="danger"
                  disabled={disabled}
                  onClick={() => void commit([{ op: 'unset', path: ['agents', id] }], revision!)}
                >
                  {tr('确认移除')}
                </Action>
                <Action type="button" title={tr('保留配置')} onClick={() => confirm(undefined)}>
                  {tr('取消')}
                </Action>
              </>
            ) : (
              <>
                {!agent.disabled && (
                  <Action
                    type="button"
                    title={tr('验证 {0} 的启动命令与连接', agent.name)}
                    aria-label={tr('检查 {0}', agent.name)}
                    disabled={!!status?.checking || busy}
                    onClick={() => refresh(id)}
                  >
                    {tr('检查连接')}
                  </Action>
                )}
                <Action
                  type="button"
                  title={agent.disabled ? tr('恢复此程序并检查连接') : tr('暂停此程序并保留会话绑定')}
                  aria-label={(agent.disabled ? tr('启用') : tr('禁用')) + ' ' + agent.name}
                  disabled={disabled || !!draft}
                  disabledReason={draft ? tr('请先结束当前编辑') : !writable ? tr('当前设置只读') : undefined}
                  onClick={() => void toggle(id, !!agent.disabled)}
                >
                  {agent.disabled ? tr('启用') : tr('禁用')}
                </Action>
                <Action
                  type="button"
                  title={tr('编辑 {0} 的显示名称和启动参数', agent.name)}
                  aria-label={tr('编辑 {0}', agent.name)}
                  disabled={disabled || !!draft || !agent.command || sensitive(agent)}
                  disabledReason={
                    draft
                      ? tr('请先结束当前编辑')
                      : !writable
                        ? tr('当前设置只读')
                        : tr('启动配置不可用或含敏感内容')
                  }
                  onClick={() => begin(id, agent)}
                >
                  {tr('编辑')}
                </Action>
                <Action
                  type="button"
                  title={tr('查看移除 {0} 的影响', agent.name)}
                  aria-label={tr('移除 {0}', agent.name)}
                  disabled={disabled || !!draft}
                  disabledReason={draft ? tr('请先结束当前编辑') : !writable ? tr('当前设置只读') : undefined}
                  onClick={() => confirm(id)}
                >
                  {tr('移除')}
                </Action>
              </>
            )}
            {!agent.disabled && status && status.state !== 'ready' && (
              <DiagnosticSummary lines={diagnostics(status, tr)} />
            )}
          </article>
        )
      })}
      {draft && (
        <form
          className="sab-account sab-detail"
          aria-label={tr('自定义 ACP 配置')}
          key={draft.id}
          onSubmit={(e) => {
            e.preventDefault()
            const fields = new FormData(e.currentTarget)
            const name = String(fields.get('name')).trim()
            const command = String(fields.get('command')).trim()
            const text = String(fields.get('args'))
            const args = text === draft.args.join('\n') ? draft.args : text.split(/\r?\n/).filter(Boolean)
            if (
              !name ||
              !validExecutableCommand(command) ||
              args.some((a) => a.includes('\0') || a.startsWith('--dsh-bridge='))
            ) {
              report('请输入名称和有效的可执行文件路径，参数每行一个。')
              return
            }
            const launch = { name, command, args }
            if (sensitive(launch)) {
              report('请使用内核自己的凭据存储，不要将密钥写入命令或参数。')
              return
            }
            if (replacing) {
              const id = 'custom-' + crypto.randomUUID()
              void commit(
                [
                  { op: 'set', path: ['agents', draft.id, 'disabled'], value: true },
                  { op: 'set', path: ['agents', id], value: launch },
                ],
                draft.revision,
                id,
              )
              return
            }
            const base = ['agents', draft.id]
            const ops: Parameters<AgentForm['mutate']>[0] = draft.create
              ? [{ op: 'set', path: base, value: launch }]
              : Object.entries(launch)
                  .filter(([key, value]) => value !== draft[key as keyof Launch])
                  .map(([key, value]) => ({ op: 'set', path: [...base, key], value }))
            if (!ops.length) {
              edit(undefined)
              return
            }
            void commit(
              ops,
              draft.revision,
              draft.create || command !== draft.command || args !== draft.args ? draft.id : undefined,
            )
          }}
        >
          <div className="sab-options">
            <label>
              {tr('显示名称')}
              <input name="name" required maxLength={80} autoComplete="off" defaultValue={draft.name} />
            </label>
            <label>
              {tr('启动命令')}
              <input
                name="command"
                required
                autoComplete="off"
                placeholder={tr('可执行文件名或完整路径')}
                onChange={(e) => setTarget(e.currentTarget.value.trim())}
                defaultValue={draft.command}
              />
            </label>
          </div>
          <div className="sab-options">
            <label>
              {tr('启动参数')}
              <textarea
                name="args"
                autoComplete="off"
                placeholder={tr('每行一个参数')}
                rows={3}
                onChange={(e) => setArgsText(e.currentTarget.value)}
                defaultValue={draft.args.join('\n')}
              />
            </label>
          </div>
          {target && (
            <p role="status">
              {tr('启动目标 ·')}{' '}
              {bundled ? tr('内置适配器 → {0}（指定外部程序请填写完整路径）', names[bundled.cli]) : target}
            </p>
          )}
          {replacing && (
            <p>{tr('更换程序或参数将停用原配置，另建独立连接。原环境变量、会话绑定和授权不会转交。')}</p>
          )}
          <p>{tr('仅使用信任的命令。保存启动设置后，DSH 会在本机运行程序并检查连接。请勿输入密钥。')}</p>
          <div className="sab-inline">
            <Action type="submit" title={tr('保存启动设置并检查新连接')} className="main" disabled={disabled}>
              {replacing ? tr('确认更换程序') : tr('保存配置')}
            </Action>
            <Action
              type="button"
              title={tr('放弃本次编辑')}
              disabled={busy}
              onClick={() => {
                edit(undefined)
                report('')
              }}
            >
              {tr('取消')}
            </Action>
          </div>
        </form>
      )}
      {error && <div role="alert">{tr.message(error)}</div>}
    </>
  )
}
