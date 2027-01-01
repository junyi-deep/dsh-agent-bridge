import { profiles } from './profile-directory.ts'
import { optionalClient } from './client-state.ts'
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import {
  approvalPolicies,
  claudeModes,
  sandboxPolicies,
  elevated,
  type Access,
  type AccessView,
  type ChangeAccess,
} from '../shared/kernel-permissions.ts'
import { Action } from './action.tsx'
import { Glyph } from './glyph.tsx'
import { Choice } from './choice.tsx'
import { names } from '../shared/schema.ts'
import type { Context } from '@deepseek-ai/cordis'

const labels = {
  default: ['手动确认', 'Manual'],
  plan: ['规划', 'Plan'],
  acceptEdits: ['自动接受编辑', 'Accept edits'],
  auto: ['自动判断', 'Auto'],
  dontAsk: ['自动拒绝需确认的操作', 'Deny if approval is needed'],
  bypassPermissions: ['跳过内核确认', 'Bypass approvals'],
  untrusted: ['不受信任时询问', 'Ask for untrusted operations'],
  'on-request': ['按需询问', 'On request'],
  never: ['从不询问', 'Never ask'],
  readOnly: ['只读', 'Read only'],
  workspaceWrite: ['工作区写入', 'Workspace write'],
  dangerFullAccess: ['完全访问', 'Full access'],
  preset: ['预选', 'Preselected'],
  pending: ['待应用', 'Pending'],
  verified: ['已核实', 'Verified'],
  unverified: ['部分权限不可核实', 'Partly unverified'],
  rejected: [
    '未能核实，已阻止发送。请核对内核支持的模式或恢复跟随。',
    'Message blocked. Check supported modes or restore defaults.',
  ],
  confirm: ['请重新确认账号、工作区和高权限。', 'Reconfirm elevated access for this account and workspace.'],
  session: ['当前会话', 'This chat'],
  workspace: ['当前工作区', 'This workspace'],
  all: ['此账号的所有工作区', 'All workspaces for this account'],
} as const
type Props = {
  host?: ReactNode
  remote: BridgeRemote
  sid: string
  provider: string
  running?: boolean
  defaults?: boolean
  zh: boolean
}
type Text = (cn: string, en: string) => string

function Editor({
  profile,
  data,
  defaults,
  t,
  onSave,
  close,
  host,
}: {
  host?: ReactNode
  data: AccessView
  profile: string
  defaults?: boolean
  t: Text
  onSave: (change: ChangeAccess) => Promise<boolean>
  close: () => void
}) {
  const [scope, target] = useState<ChangeAccess['scope']>(defaults ? 'workspace' : 'session')
  const [choice, set] = useState<Access>(defaults ? data.workspaceDefault : data.requested)
  const [confirmed, confirm] = useState(false)
  const [busy, saving] = useState(false)
  const [error, report] = useState(false)
  const update = (v: Access) => {
    set(v)
    confirm(false)
  }
  const label = (id: keyof typeof labels) => t(labels[id][0], labels[id][1])
  const summary = (v: Access) =>
    v.mode
      ? label(v.mode)
      : [v.approval && label(v.approval), v.sandbox && label(v.sandbox)].filter(Boolean).join(' · ')
  const follow = t('恢复跟随', 'Restore defaults')
  const save = async (stop = false) => {
    saving(true)
    const ok = await onSave({ scope, choice, revision: data.revision, confirm: confirmed, stop })
    saving(false)
    if (ok) close()
    else report(true)
  }
  const high = elevated(choice)
  const row = <K extends keyof Access>(title: string, key: K, options: readonly NonNullable<Access[K]>[]) => (
    <fieldset>
      <legend>{title}</legend>
      {options.map((value) => (
        <Action
          type="button"
          key={value}
          disabled={busy}
          aria-pressed={choice[key] === value}
          title={title + ' · ' + label(value)}
          onClick={() => update({ ...choice, [key]: value })}
        >
          {label(value)}
        </Action>
      ))}
    </fieldset>
  )
  return (
    <section className="sab sab-permissions">
      <h3>
        {profile} · {t('内核权限', 'Kernel permissions')}
      </h3>
      <small>{data.workspace}</small>
      <p role="status">
        {label(data.state)} · {summary(data.requested) || t('跟随内核配置', 'Use kernel configuration')}{' '}
        {data.source && ' · ' + label(data.source)}
      </p>
      {data.unsupported && (
        <p role="alert">
          {t(
            '此连接曾收到无法核实范围的额外权限申请，未授权。',
            'An additional request on this connection was denied because its scope could not be verified.',
          )}
        </p>
      )}
      {data.actual && (
        <p>
          {t('上次内核回执', 'Last kernel receipt')} · {summary(data.actual) || t('不可核实', 'Unverified')}
        </p>
      )}
      {defaults && (
        <fieldset>
          <legend>{t('长期默认范围', 'Default scope')}</legend>
          {(['workspace', 'all'] as const).map((id) => (
            <Action
              type="button"
              key={id}
              title={label(id)}
              aria-pressed={id === scope}
              onClick={() => {
                target(id)
                update(id === 'workspace' ? data.workspaceDefault : data.globalDefault)
              }}
            >
              {label(id)}
            </Action>
          ))}
        </fieldset>
      )}
      {data.kernel === 'claude' ? (
        row(t('审批模式', 'Permission mode'), 'mode', claudeModes)
      ) : (
        <>
          <fieldset>
            <legend>{t('常用预设', 'Presets')}</legend>
            <Action
              type="button"
              title={t('只读，按需询问', 'Read only and ask on request')}
              onClick={() => update({ approval: 'on-request', sandbox: 'readOnly' })}
            >
              {t('只读审查', 'Review')}
            </Action>
            <Action
              type="button"
              title={t('可写工作区，按需询问', 'Write in the workspace and ask on request')}
              onClick={() => update({ approval: 'on-request', sandbox: 'workspaceWrite' })}
            >
              {t('工作区编辑', 'Edit workspace')}
            </Action>
            <Action
              type="button"
              title={t('解除沙箱并关闭询问', 'Remove sandbox restrictions and disable prompts')}
              onClick={() => update({ approval: 'never', sandbox: 'dangerFullAccess' })}
            >
              {t('不受限执行', 'Unrestricted execution')}
            </Action>
          </fieldset>
          {row(t('审批模式', 'Approvals'), 'approval', approvalPolicies)}
          {row(t('文件访问范围', 'File access'), 'sandbox', sandboxPolicies)}
          <small>
            {t(
              '只读和工作区写入均关闭网络访问。从不询问不会解除沙箱。',
              'Read only and workspace write disable network access. Never ask keeps sandbox limits.',
            )}
          </small>
        </>
      )}
      <Action
        type="button"
        title={t('清除此范围的覆盖，跟随上一级默认值', 'Clear this override and use the inherited default')}
        disabled={busy}
        onClick={() => update({})}
      >
        {follow}
      </Action>
      <p>{t('内核在发送前核实所选权限。', 'The kernel verifies your choice before sending.')}</p>
      {host && (
        <section className="sab-host-permissions sab-acp-tip-scope">
          <h3>{t('DSH 工具权限', 'DSH tool permissions')}</h3>
          {host}
          <small>
            {t(
              '此预设独立生效，仍可通过 /permission 修改。',
              'This separate preset also responds to /permission.',
            )}
          </small>
        </section>
      )}
      {data.running && (
        <p>
          {t(
            '任务仍按原权限运行。更改在下轮应用，停止不会撤销已执行的操作。',
            'The task keeps its current access until the next turn. Stopping cannot undo completed actions.',
          )}
        </p>
      )}
      {high && (
        <label role="alert">
          <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.currentTarget.checked)} />
          {profile} · {label(scope)} ·{' '}
          {t(
            '确认高权限。可能跳过询问或访问工作区外的资源。',
            'Confirm elevated access. The kernel may skip prompts or access resources outside the workspace.',
          )}
        </label>
      )}
      {error && (
        <p role="alert">
          {t('未能保存，请重新打开核对当前设置。', 'Could not save. Reopen to check current settings.')}
        </p>
      )}
      <footer>
        <Action type="button" title={t('放弃本次权限编辑', 'Discard permission edits')} onClick={close}>
          {t('取消', 'Cancel')}
        </Action>
        {data.running && !defaults && !high && (
          <Action
            type="button"
            title={t('停止当前任务，在下轮前应用', 'Stop and apply before the next turn')}
            disabled={busy}
            onClick={() => void save(true)}
          >
            {t('停止任务后应用', 'Stop and apply')}
          </Action>
        )}
        <Action
          type="button"
          className="main"
          disabled={busy || (high && !confirmed)}
          disabledReason={!busy ? t('请先确认高权限范围', 'Confirm elevated access first') : undefined}
          title={label(scope) + ' · ' + (summary(choice) || follow)}
          onClick={() => void save()}
        >
          {defaults ? t('保存长期默认值', 'Save default') : t('仅覆盖当前会话', 'Apply to this chat')}
        </Action>
      </footer>
    </section>
  )
}

export function PermissionMenu({ host, remote, sid, provider, running, defaults, zh }: Props) {
  const account = profiles.useValue()?.get(provider)?.label
  const [data, show] = useState<AccessView | null>()
  const [open, toggle] = useState(false)
  const t: Text = (cn, en) => (zh ? cn : en)
  const title = defaults ? t('默认内核权限', 'Default kernel permissions') : t('权限', 'Permissions')
  useEffect(() => {
    const controller = new AbortController()
    void remote
      .permissions({ sid, provider }, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) show(r.ok ? r.value : null)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [sid, provider, running, remote, open])
  if (!data) return host ?? null
  const high = elevated(data.requested) || elevated(data.actual ?? {})
  const close = () => toggle(false)
  return (
    <span className="sab-kernel">
      <Action
        type="button"
        className={'sab-trigger' + (high ? ' sab-elevated' : '')}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          t('设置内核权限', 'Configure kernel permissions') +
          ' · ' +
          names[data.kernel] +
          ' · ' +
          labels[data.state][zh ? 0 : 1]
        }
        onClick={() => toggle(true)}
      >
        <Glyph name={high ? 'failed' : 'lock'} />
        <span>{high ? t('高权限', 'Elevated') : title}</span>
      </Action>
      <Modal open={open} title={title} onClose={close} headless>
        <Editor
          key={data.revision}
          profile={account || names[data.kernel]}
          host={host}
          data={data}
          defaults={defaults}
          t={t}
          close={close}
          onSave={async (change) => {
            const result = await remote.permissions({ sid, provider, change }).catch(() => null)
            if (!result?.ok || !result.value) return false
            show(result.value)
            return true
          }}
        />
      </Modal>
    </span>
  )
}

export function installPermissionMenu(ctx: Context) {
  const service = optionalClient(ctx, 'remote.agentBridge', (child) => child.remote.agentBridge)
  ctx.provide('agentBridgePermissionMenu', {
    component: (props: Pick<Props, 'sid' | 'provider' | 'running' | 'host'>) => {
      const locale = ctx.get('locale', false)
      const language = useSyncExternalStore(
        (fn) => locale?.subscribe(fn) ?? (() => {}),
        () => locale?.getLocale().active,
      )
      const remote = service.useValue()
      return remote ? (
        <PermissionMenu {...props} remote={remote} zh={language?.startsWith('zh') ?? false} />
      ) : (
        props.host
      )
    },
  })
}

export function PermissionDefaults({
  remote,
  provider,
  zh,
}: {
  remote: BridgeRemote
  provider: string
  zh: boolean
}) {
  const [rows, set] = useState<{ id: string; label: string }[]>([])
  const [sid, pick] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void remote
      .snapshot({}, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted && r.ok)
          set(
            r.value.workspaces.flatMap((ws) => {
              const session = r.value.sessions.find((s) => s.wid === ws.id && !s.archived && !s.child)
              return session ? [{ id: session.id, label: ws.title }] : []
            }),
          )
      })
      .catch(() => {})
    return () => controller.abort()
  }, [remote])
  const id = sid || rows[0]?.id
  if (!id) return null
  return (
    <div className="sab-inline">
      <Choice
        label={zh ? '权限默认值适用的工作区' : 'Workspace for permissions'}
        value={id}
        items={rows}
        onChange={pick}
      />
      <PermissionMenu key={provider + id} remote={remote} sid={id} provider={provider} defaults zh={zh} />
    </div>
  )
}
