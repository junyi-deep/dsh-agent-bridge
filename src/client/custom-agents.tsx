import { useState, useSyncExternalStore } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { CredentialScanner } from '@deepseek-ai/dsh-util-text-secrets'
import { validExecutableCommand, ACP_AGENT_ID_PATTERN } from '../../vendor/acp/src/contract/agent-config.ts'
import type { ManagerRow } from '../shared/manager.ts'
import { Action } from './action.tsx'
import { Glyph } from './glyph.tsx'

type Launch = { name: string; command: string; args: string[] }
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
  refresh,
}: {
  form: AgentForm
  rows: ManagerRow[]
  refresh: (id?: string) => void
}) {
  const { value, revision, writable } = useSyncExternalStore(
    (fn) => form.subscribe(fn),
    () => form.getSnapshot(),
  )
  const [draft, edit] = useState<Draft>()
  const [removing, confirm] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const managed = new Set(rows.flatMap((row) => row.profiles?.map((p) => p.id) ?? []))
  const custom = Object.entries(value?.agents ?? {}).filter(
    ([id]) => !managed.has(id) && ACP_AGENT_ID_PATTERN.test(id),
  )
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
      <div className="sat-health-heading">
        <h3>自定义 ACP</h3>
        <Action
          type="button"
          title="指定可执行文件和启动参数，接入自定义 ACP 内核"
          disabled={disabled || !!draft}
          onClick={() => begin()}
        >
          <Glyph name="plus" />
          添加自定义 ACP
        </Action>
      </div>
      {custom.map(([id, agent]) => (
        <article key={id} className="sab-inline sab-custom">
          <strong>{agent.name}</strong>
          <span className="sab-spacer" />
          {removing === id ? (
            <>
              <span>移除后无法恢复原绑定。保留 DSH 会话历史。</span>
              <Action
                type="button"
                title={'移除 ' + agent.name + ' 的启动配置'}
                className="danger"
                disabled={disabled}
                onClick={() => void commit([{ op: 'unset', path: ['agents', id] }], revision!)}
              >
                确认移除
              </Action>
              <Action type="button" title="保留配置" onClick={() => confirm(undefined)}>
                取消
              </Action>
            </>
          ) : (
            <>
              <Action
                type="button"
                title={'编辑 ' + agent.name + ' 的显示名称和启动参数'}
                aria-label={'编辑 ' + agent.name}
                disabled={disabled || !!draft || sensitive(agent)}
                onClick={() => begin(id, agent)}
              >
                编辑
              </Action>
              <Action
                type="button"
                title={'查看移除 ' + agent.name + ' 的影响'}
                aria-label={'移除 ' + agent.name}
                disabled={disabled || !!draft}
                onClick={() => confirm(id)}
              >
                移除
              </Action>
            </>
          )}
        </article>
      ))}
      {draft && (
        <form
          className="sab-account sab-detail"
          aria-label="自定义 ACP 配置"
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
              显示名称
              <input name="name" required maxLength={80} autoComplete="off" defaultValue={draft.name} />
            </label>
            <label>
              启动命令
              <input
                name="command"
                required
                autoComplete="off"
                placeholder="可执行文件名或完整路径"
                defaultValue={draft.command}
              />
            </label>
          </div>
          <div className="sab-options">
            <label>
              启动参数
              <textarea
                name="args"
                autoComplete="off"
                placeholder="每行一个参数"
                rows={3}
                defaultValue={draft.args.join('\n')}
              />
            </label>
          </div>
          <p>仅使用信任的命令。保存启动设置后，DSH 会在本机运行程序并检查连接。请勿输入密钥。</p>
          <div className="sab-inline">
            <Action type="submit" title="保存启动设置并检查新连接" className="main" disabled={disabled}>
              保存配置
            </Action>
            <Action
              type="button"
              title="放弃本次编辑"
              disabled={busy}
              onClick={() => {
                edit(undefined)
                report('')
              }}
            >
              取消
            </Action>
          </div>
        </form>
      )}
      {error && <div role="alert">{error}</div>}
    </>
  )
}
