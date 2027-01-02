import { Language, useLanguage } from './i18n.tsx'
import { profiles } from './profile-directory.ts'
import { optionalClient } from './client-state.ts'
import { type ReactNode, useEffect, useState, useRef } from 'react'
import { Menu, MenuItemButton, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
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
import { Action, Disclosure } from './action.tsx'
import { Glyph } from './glyph.tsx'
import { useSessionDetails } from '../../vendor/acp/src/client/ui/session-menu.ts'
import { Choice, MenuCaption } from './choice.tsx'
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
const modeHints = {
  default: ['需要审批时逐次询问', 'Ask when an operation needs approval'],
  plan: ['先制定计划，等待批准后再执行', 'Plan first and wait for approval before executing'],
  acceptEdits: [
    '自动接受文件编辑，命令仍可能需要确认',
    'Accept file edits automatically. Commands may still require approval.',
  ],
  auto: ['由内核判断哪些操作需要确认', 'Let the kernel decide when to ask'],
  dontAsk: ['需要确认时直接拒绝该操作', 'Deny operations that require approval'],
  bypassPermissions: [
    '允许内核跳过审批，仅用于可信环境',
    'Allow the kernel to bypass approvals in trusted environments only',
  ],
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

type Scope = ChangeAccess['scope']
type Page =
  | { kind: 'main' }
  | { kind: 'advanced'; draft: Access; revision: string }
  | { kind: 'confirm'; draft: Access; revision: string }

export function PermissionMenu({ host, remote, sid, provider, running, defaults, zh }: Props) {
  const account = profiles.useValue()?.get(provider)?.label
  const [data, show] = useState<AccessView | null>()
  const [open, toggle] = useState(false)
  const [page, setPage] = useState<Page>({ kind: 'main' })
  const [scope, target] = useState<Scope>(defaults ? 'workspace' : 'session')
  const [busy, saving] = useState(false)
  const [error, report] = useState(false)
  const details = useSessionDetails(sid, provider, !!host && !!data)
  // The stock preset opens its own portal. Its pointer events still traverse
  // the React parent, so only exempt that exact target from outside dismissal.
  const hostPointer = useRef<EventTarget | null>(null)
  const t: Text = (cn, en) => (zh ? cn : en)
  const title = defaults
    ? t('默认内核权限', 'Default kernel permissions')
    : host
      ? t('会话设置', 'Session settings')
      : t('权限', 'Permissions')
  useEffect(() => {
    const controller = new AbortController()
    void remote
      .permissions({ sid, provider }, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) show(r.ok ? r.value : null)
      })
      .catch(() => {
        if (defaults && !controller.signal.aborted) show((previous) => previous ?? null)
      })
    return () => controller.abort()
  }, [sid, provider, running, remote, open, defaults])
  if (defaults && !data)
    return (
      <Action
        disabled
        title={title}
        disabledReason={
          data === null
            ? t('当前内核或工作区无法设置默认权限', 'Defaults are unavailable for this kernel or workspace')
            : t('正在读取权限', 'Loading permissions')
        }
      >
        <Glyph name="lock" />
        {title}
      </Action>
    )
  if (!data) return host ?? null

  const label = (id: keyof typeof labels) => t(labels[id][0], labels[id][1])
  const summary = (v: Access) =>
    v.mode
      ? label(v.mode)
      : [v.approval && label(v.approval), v.sandbox && label(v.sandbox)].filter(Boolean).join(' · ')
  const follow = t('跟随内核', 'Kernel default')
  const kernel = names[data.kernel]
  const presets = [
    { name: t('只读审查', 'Review'), approval: 'on-request', sandbox: 'readOnly' },
    { name: t('工作区编辑', 'Edit workspace'), approval: 'on-request', sandbox: 'workspaceWrite' },
    { name: t('不受限执行', 'Unrestricted execution'), approval: 'never', sandbox: 'dangerFullAccess' },
  ] as const
  const preset = (v: Access) => presets.find((p) => v.approval === p.approval && v.sandbox === p.sandbox)
  const short = (v: Access) =>
    v.mode ? label(v.mode) : (preset(v)?.name ?? (summary(v) ? t('自定义', 'Custom') : follow))
  const current =
    scope === 'workspace' ? data.workspaceDefault : scope === 'all' ? data.globalDefault : data.session
  const inherited =
    scope === 'all'
      ? {}
      : scope === 'session' && summary(data.workspaceDefault)
        ? data.workspaceDefault
        : data.globalDefault
  const effective = defaults ? current : data.requested
  const last = !defaults && data.actual && summary(data.actual)
  const high = elevated(effective) || (!defaults && elevated(data.actual ?? {}))
  const active = !defaults && (running || data.running)
  const main = () => setPage({ kind: 'main' })
  const close = () => {
    hostPointer.current = null
    toggle(false)
    main()
    report(false)
    target(defaults ? 'workspace' : 'session')
  }
  const save = async (choice: Access, confirm = false, stop = false) => {
    if (busy) return
    saving(true)
    const change = { scope, choice, revision: data.revision, confirm, stop }
    const result = await remote.permissions({ sid, provider, change }).catch(() => null)
    saving(false)
    if (!result?.ok || !result.value) return report(true)
    show(result.value)
    close()
  }
  const choose = (choice: Access) => {
    if (elevated(choice) || active || defaults)
      setPage({ kind: 'confirm', draft: choice, revision: data.revision })
    else void save(choice)
  }

  const rows: MenuEntry[] = []
  const selected: string[] = []
  const handlers = new Map<string, () => void>()
  const heading = (text: string) => rows.push({ type: 'label', id: 'label-' + rows.length, text })
  const divider = () => rows.push({ type: 'separator', id: 'line-' + rows.length })
  const row = (id: string, name: string, run: () => void, checked = false, hint = name, danger = false) => {
    if (checked) selected.push(id)
    handlers.set(id, run)
    rows.push({
      id,
      disabled: busy,
      danger,
      label: (
        <MenuCaption label={name} hint={hint}>
          <span>{name}</span>
        </MenuCaption>
      ),
    })
  }
  const back = () =>
    row('back', t('返回', 'Back'), main, false, t('放弃更改并返回', 'Discard changes and go back'))
  const changed = page.kind !== 'main' && data.revision !== page.revision
  let confirmation: ReactNode
  if (error || changed) {
    heading(
      t(
        '权限已变化或未能保存，请重新打开核对。',
        'Permissions changed or could not be saved. Reopen to check.',
      ),
    )
    row('close', t('关闭', 'Close'), close)
  } else if (page.kind === 'confirm') {
    const choice = page.draft
    const high = elevated(choice)
    back()
    divider()
    heading((account || kernel) + ' · ' + label(scope))
    const apply = high
      ? t('确认开启高权限', 'Confirm elevated access')
      : defaults
        ? t('保存长期默认值', 'Save default')
        : t('下轮应用', 'Apply next turn')
    const stop = t('停止任务后应用', 'Stop and apply')
    confirmation = (
      <>
        <div className="sab-access-details sab-access-confirm">
          <strong>{summary(choice) || follow}</strong>
          {scope !== 'all' && (
            <details>
              <Disclosure title={data.workspace}>
                {data.workspace.split(/[\\/]/).filter(Boolean).at(-1) || data.workspace}
              </Disclosure>
              {data.workspace}
            </details>
          )}
          {high && (
            <div role="alert">
              {t(
                '可能跳过审批或访问工作区外的资源。仅在可信环境中启用。',
                'This may bypass approvals or access files outside the workspace. Use only in trusted environments.',
              )}
            </div>
          )}
          {active && (
            <div>
              {t(
                '当前任务保持原权限，更改从下轮生效。',
                'The current task keeps its access until the next turn.',
              )}
            </div>
          )}
        </div>
        <MenuItemButton disabled={busy} danger={high} onSelect={() => void save(choice, high)}>
          <MenuCaption label={apply} hint={apply + ' · ' + label(scope)}>
            <span>{apply}</span>
          </MenuCaption>
        </MenuItemButton>
        {active && !high && (
          <MenuItemButton disabled={busy} onSelect={() => void save(choice, false, true)}>
            <MenuCaption label={stop} hint={stop}>
              <span>{stop}</span>
            </MenuCaption>
          </MenuItemButton>
        )}
      </>
    )
  } else if (page.kind === 'advanced') {
    const draft = page.draft
    back()
    heading(t('审批模式', 'Approvals'))
    for (const approval of approvalPolicies)
      row(
        approval,
        label(approval),
        () => setPage({ ...page, draft: { ...draft, approval } }),
        draft.approval === approval,
      )
    divider()
    heading(t('文件访问范围', 'File access'))
    for (const sandbox of sandboxPolicies)
      row(
        sandbox,
        label(sandbox),
        () => setPage({ ...page, draft: { ...draft, sandbox } }),
        draft.sandbox === sandbox,
      )
    divider()
    row('apply', t('应用设置', 'Apply settings'), () => choose(draft), false, summary(draft))
  } else {
    if (defaults) {
      heading(t('默认权限范围', 'Default scope'))
      for (const id of ['workspace', 'all'] as const)
        row(id, label(id), () => target(id), id === scope, id === 'workspace' ? data.workspace : label(id))
      divider()
    }
    heading(kernel + ' · ' + t('审批模式', 'Approvals'))
    const inheritLabel = summary(inherited) ? t('跟随上级', 'Inherit') + ' · ' + short(inherited) : follow
    row(
      'follow',
      inheritLabel,
      () => choose({}),
      !summary(current),
      t('清除此范围的覆盖，跟随上一级默认值', 'Clear this override and use the inherited default'),
    )
    if (data.kernel === 'claude') {
      for (const mode of claudeModes) {
        const text = label(mode)
        row(
          mode,
          text,
          () => choose({ mode }),
          current.mode === mode,
          modeHints[mode][zh ? 0 : 1],
          mode === 'bypassPermissions',
        )
      }
    } else {
      for (const { name, approval, sandbox } of presets)
        row(
          sandbox,
          name,
          () => choose({ approval, sandbox }),
          preset(current)?.sandbox === sandbox,
          label(approval) + ' · ' + label(sandbox),
          sandbox === 'dangerFullAccess',
        )
      const draft = summary(current) ? current : inherited
      row(
        'advanced',
        t('自定义审批和文件访问…', 'Custom approvals and file access…'),
        () => setPage({ kind: 'advanced', draft, revision: data.revision }),
        !!summary(current) && !preset(current),
        summary(draft) || t('分别设置审批和沙箱', 'Set approvals and sandbox separately'),
      )
    }
    if (details?.commands) {
      divider()
      row(
        'commands',
        t('Agent 命令', 'Agent commands'),
        () => {
          close()
          details.commands?.()
        },
        false,
        t('查看内核提供的命令', 'View available kernel commands'),
      )
    }
  }
  const state = data.state === 'preset' ? '' : label(data.state)
  const hint = [
    t('设置内核权限', 'Configure kernel permissions'),
    kernel,
    summary(effective) || follow,
    state,
    data.source && label(data.source),
    last && t('上次内核回执', 'Last kernel receipt') + ' · ' + last,
  ]
    .filter(Boolean)
    .join(' · ')
  const caption = host ? (high ? t('会话 · 高权限', 'Session · Elevated') : t('会话', 'Session')) : title
  return (
    <span
      className="sab-kernel"
      data-bridge-permissions={host ? '' : undefined}
      onKeyDownCapture={(e) => {
        // DSH normally selects a focused menu item on Tab. Do not grant access
        // or interrupt a task as a side effect of focus traversal.
        if (open && e.key === 'Tab' && e.target instanceof Element && e.target.closest('.sab-access-list')) {
          e.stopPropagation()
          close()
        }
      }}
    >
      <Menu
        open={open}
        side={defaults ? 'bottom' : 'top'}
        align="start"
        portal
        autoFocus
        listClassName="sab-access-list"
        items={rows}
        selectedIds={selected}
        onSelect={(id) => {
          if (!busy) handlers.get(id)?.()
        }}
        onClose={close}
        isExternalTrigger={(node) => node === hostPointer.current}
        anchor={
          <Action
            type="button"
            className={'sab-trigger' + (high ? ' sab-elevated' : '')}
            aria-label={title}
            aria-haspopup="menu"
            aria-expanded={open}
            title={hint}
            disabled={busy}
            onClick={() => (open ? close() : toggle(true))}
            onKeyDown={(e) => {
              if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault()
                toggle(true)
              }
            }}
          >
            <Glyph name={high ? 'failed' : host ? '设置' : 'lock'} />
            <span>{caption}</span>
            <Glyph name="down" />
          </Action>
        }
      >
        {confirmation}
        <div className="sab-access-details">
          {page.kind === 'advanced' &&
            t(
              '只读和工作区写入均关闭网络访问。从不询问不会解除沙箱。',
              'Read only and workspace write disable network access. Never ask keeps sandbox limits.',
            )}
          {page.kind === 'main' && !error && (
            <>
              {host && (
                <div
                  className="sab-host-permissions sab-acp-tip-scope"
                  onPointerDownCapture={(event) => {
                    hostPointer.current = event.target
                  }}
                >
                  <span>{t('DSH 工具权限', 'DSH tool permissions')}</span>
                  {host}
                </div>
              )}
              {state && <div role="status">{[kernel, state, last].filter(Boolean).join(' · ')}</div>}
              {data.unsupported && (
                <div role="alert">
                  {t('额外权限范围无法核实，已拒绝。', 'An unverifiable permission request was denied.')}
                </div>
              )}
              {details?.notes.map((text, index) => (
                <div key={index}>{text}</div>
              ))}
            </>
          )}
        </div>
      </Menu>
    </span>
  )
}

export function installPermissionMenu(ctx: Context) {
  const service = optionalClient(ctx, 'remote.agentBridge', (child) => child.remote.agentBridge)
  ctx.provide('agentBridgePermissionMenu', {
    component: (props: Pick<Props, 'sid' | 'provider' | 'running' | 'host'>) => {
      const tr = useLanguage(ctx)
      const remote = service.useValue()
      return remote ? (
        <Language.Provider value={tr}>
          <PermissionMenu {...props} remote={remote} zh={tr.zh} />
        </Language.Provider>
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
  const label = zh ? '默认权限适用的工作区' : 'Workspace for default permissions'
  return (
    <div className="sab-permission-defaults">
      <label>
        {label}
        <Choice
          label={label}
          title={
            zh
              ? '选择要设置默认权限的工作区，不会切换会话内核'
              : 'Choose where to set defaults without switching chat kernels'
          }
          value={id}
          items={rows}
          onChange={pick}
        />
      </label>
      <PermissionMenu key={provider + id} remote={remote} sid={id} provider={provider} defaults zh={zh} />
    </div>
  )
}
