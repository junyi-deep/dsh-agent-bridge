import { useText, localized, type Localized } from './i18n.tsx'
import { ReviewSettings } from './review-settings.tsx'
import { PermissionDefaults } from './kernel-permissions.tsx'
import type { AgentForm } from './custom-agents.tsx'
import { Management } from './management.tsx'
import { Action } from './action.tsx'
import { Glyph } from './glyph.tsx'
import { AgentIcon } from './icons.tsx'
import { acpRouteId, acpAgentIdFromRoute } from '../../vendor/acp/src/contract/agent-config.ts'
import { engine, profiles } from './profile-directory.ts'
import { Choice } from './choice.tsx'
import { useEffect, useState, useRef, useSyncExternalStore } from 'react'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { BridgeRemote, DefaultModel } from '../shared/bridge-remote.ts'
import type { Adapter } from './kernels.ts'
import {
  agentModelLabel,
  diagnostics,
  scanHealth,
  agentRows,
  menuGroups,
  menuTarget,
  modelDetail,
  providerOption,
  routeFor,
  type Health,
} from './kernels.ts'

export type SettingsProps = {
  zh?: boolean
  form?: AgentForm
  revision: number
  remote: BridgeRemote
  adapter: () => Adapter | undefined
  subscribe: (listener: () => void) => () => void
  catalog: () => Promise<RemoteResult<ModelCatalog>>
}

export function Settings({ zh = false, form, remote, adapter, subscribe, catalog, revision }: SettingsProps) {
  const tr = useText()
  const acp = useSyncExternalStore(subscribe, adapter)
  const [data, setData] = useState<ModelCatalog>()
  const [agents, setAgents] = useState<Health[]>()
  const [version, setVersion] = useState('—')
  const [draft, setDraft] = useState<DefaultModel>()
  const [activity, setActivity] = useState<'loading' | 'saving' | null>('loading')
  const busy = activity === 'saving' || (activity === 'loading' && !data)
  const [note, setNote] = useState<string | Localized>('')
  const [changes, reload] = useState(0)
  const generation = useRef(0)
  const dirty = draft?.provider !== data?.default.provider || draft?.model !== data?.default.model
  const [expanded, expand] = useState<string>()
  const [target, setTarget] = useState<string>()
  async function load(id?: string | true) {
    const token = ++generation.current
    setActivity('loading')
    setTarget(typeof id === 'string' ? id : undefined)
    setNote('')
    try {
      const readCatalog = async () => {
        const models = await catalog().catch(() => undefined)
        if (generation.current !== token || !models?.ok) return false
        setData(models.value)
        if (!dirty) setDraft(models.value.default)
        return true
      }
      const active = () => generation.current === token
      const show = (rows: Health[]) => {
        if (active()) setAgents(rows)
      }
      const scan = async () => {
        const local = await remote.scanAgents({})
        if (!local.ok || !active()) throw new Error(tr('无法扫描本机命令'))
        return local.value
      }
      void remote
        .hostVersion({})
        .then((host) => {
          if (active()) setVersion(host.ok ? host.value : '—')
        })
        .catch(() => {})
      const catalogRead = id ? undefined : readCatalog()
      const initial = acp && (await scanHealth(acp, scan, id, show, active).catch(() => undefined))
      if (!active()) return
      let health = initial
      if (acp && health && typeof id === 'string' && !health.agents.some((row) => row.id === id)) {
        // The host may still be publishing a newly added account to the adapter.
        for (let i = 0; i < 5 && active(); i++) {
          await new Promise((resolve) => setTimeout(resolve, 400))
          if (!active()) return
          health = await scanHealth(acp, scan, id, show, active)
          if (health.agents.some((row) => row.id === id)) break
        }
      }
      setAgents(health?.agents)
      // A cold profile writes defaults after services mount. Do not invalidate a
      // running probe, and stop waiting on detach or on an intentionally empty list.
      if (acp && health) {
        for (let i = 0; i < 6 && !health.agents.length; i++) {
          await new Promise((resolve) => setTimeout(resolve, 400))
          if (!active()) return
          health = await scanHealth(acp, scan, id, show, active)
          show(health.agents)
        }
      }
      if (!active()) return
      const catalogOk =
        (data && typeof id === 'string' && !health?.connected) || (await (catalogRead ?? readCatalog()))
      if (!active()) return
      // Model discovery can finish while the settings panel is opening.
      if (acp && health && health.agents.some((a) => a.checking || a.state === 'saved-unverified')) {
        let latest = await scanHealth(acp, scan)
        show(latest.agents)
        // In-flight probes are owned by the host. Refresh their snapshots without
        // blocking the controls or re-launching an agent on subsequent reads.
        if (latest.agents.some((a) => a.checking)) {
          void (async () => {
            for (let i = 0; i < 35 && active(); i++) {
              await new Promise((resolve) => setTimeout(resolve, 1000))
              if (!active()) return
              latest = await scanHealth(acp, scan)
              show(latest.agents)
              if (!latest.agents.some((a) => a.checking)) {
                if (active()) setNote('连接检查完成。')
                return
              }
            }
            if (active()) setNote('检查仍未完成，可稍后重新扫描。')
          })().catch(() => {
            if (active()) setNote('无法刷新内核状态，请重新扫描。')
          })
        } else if (health.agents.some((a) => a.checking)) {
          health.note = localized((tr) => tr('连接检查完成。'))
        }
      }
      if (!active()) return
      if (!acp) setNote('正在等待内核服务，请检查插件是否已启用。')
      else if (!health) setNote('无法读取内核状态，请检查宿主连接和设置权限。')
      else if (!catalogOk) setNote('无法读取模型目录，请重新扫描。')
      else setNote(health.note ?? '')
    } catch {
      if (generation.current === token) setNote('无法连接宿主，请重新扫描。')
    } finally {
      if (generation.current === token) {
        setActivity(null)
        setTarget(undefined)
      }
    }
  }
  useEffect(() => {
    void load()
    return () => {
      generation.current++
    }
  }, [acp, revision])
  async function save() {
    if (!data || !draft) return
    setActivity('saving')
    setNote('')
    try {
      const { provider, model } = draft
      const reply = await remote.setDefault({ provider, model })
      setNote(reply.ok ? reply.value.note : reply.error.message)
      if (reply.ok && reply.value.ok) setData({ ...data, default: draft })
    } catch {
      setNote('保存失败，请检查连接并重试')
    } finally {
      setActivity(null)
    }
  }
  const known = profiles.useValue()
  const groups = menuGroups(data?.groups ?? [], known, draft?.provider, undefined, tr)
  const group = groups.find((g) => g.id === draft?.provider)
  const valid = group?.models.some((m) => m.id === draft?.model)
  return (
    <section className="sab-settings">
      <h3>{tr('新会话')}</h3>
      <div className="sab-defaults">
        <label>
          {tr('默认内核')}
          <Choice
            label={tr('新会话默认内核')}
            disabled={busy || !groups.length}
            value={draft?.provider ?? ''}
            placeholder={draft?.provider ? tr('原内核不可用，请改选') : tr('请选择')}
            onChange={(id) => {
              const selected = routeFor(groups, id, data?.default)
              setDraft(selected ? menuTarget(groups, selected) : { provider: id, model: '' })
            }}
            items={groups.map((p) => ({ ...providerOption(p, groups, tr), caption: p.name || p.id }))}
          />
        </label>
        <label>
          {tr('默认模型')}
          <Choice
            label={tr('默认模型')}
            disabled={busy || !group}
            value={draft?.model ?? ''}
            placeholder={
              draft?.model
                ? (group?.models.length && agentModelLabel(group.id, draft.model, tr)) ||
                  tr('{0}（不可用）', draft.model)
                : group?.models.length
                  ? tr('请选择模型')
                  : tr('无可选模型')
            }
            onChange={(id) => group && setDraft(menuTarget(groups, { provider: group.id, model: id }))}
            items={
              group?.models.map((m) => ({
                id: m.id,
                label: m.caption ?? m.name,
                provider: group.id,
                detail: modelDetail(m, tr),
              })) ?? []
            }
          />
        </label>
        <Action
          title={tr('将选中的内核和模型设为 DSH 新会话默认值')}
          className="main"
          aria-busy={activity === 'saving'}
          disabled={busy || !dirty || !valid}
          onClick={() => void save()}
        >
          <Glyph name={activity === 'saving' ? 'running' : 'check'} />
          {activity === 'saving' ? tr('保存中…') : tr('保存')}
        </Action>
      </div>
      {group && ['claude', 'codex'].includes(engine(group.id)) && (
        <PermissionDefaults remote={remote} provider={group.id} zh={zh} />
      )}
      <p>{tr('与 DSH 共用新会话默认模型。选择「跟随内核默认」时，由内核决定实际模型。')}</p>
      <div className="sab-health-heading">
        <h3>{tr('内核管理')}</h3>
        <Action
          aria-busy={activity === 'loading' && !target}
          title={tr('重新检测本机命令和内核连接')}
          disabled={busy}
          onClick={() => {
            reload((n) => n + 1)
            void load(true)
          }}
        >
          <Glyph name={busy && !target ? 'running' : 'refresh'} />
          {activity === 'loading' && !target ? tr('扫描中…') : tr('重新扫描')}
        </Action>
      </div>
      <div role="status" className="sab-settings-note">
        {tr.message(note)}
      </div>
      <Management form={form} remote={remote} agents={agents} refresh={load} revision={revision + changes} />
      {form && <ReviewSettings form={form} adapter={acp} agents={agents} zh={zh} />}
      <h3>{tr('宿主与已注册配置')}</h3>
      {agentRows(data?.groups ?? [], agents, !!acp, version, tr)
        .filter(
          (row) =>
            row.id === 'dsh' ||
            (!form && agents?.some((a) => acpRouteId(a.id) === row.id && !a.local?.standard)),
        )
        .map((row) => {
          const info = agents?.find((a) => acpRouteId(a.id) === row.id)
          const details = info && diagnostics(info, tr)
          const open = expanded === row.id && !!details?.length
          const label = (
            <>
              <AgentIcon agent={engine(row.id)} />
              {row.name}
            </>
          )
          return (
            <div className="sab-health" key={row.id}>
              {details?.length ? (
                <Action
                  className="sab-health-name"
                  title={tr('{0}{1} 的命令路径与诊断', open ? tr('收起') : tr('查看'), row.name)}
                  aria-expanded={open}
                  onClick={() => expand(open ? undefined : row.id)}
                >
                  {label}
                  <Glyph name="down" />
                </Action>
              ) : (
                <strong>{label}</strong>
              )}
              <span
                className="sab-health-state"
                data-ok={
                  info?.state === 'ready' ||
                  (row.id === 'dsh' && row.status === tr('有可选模型')) ||
                  undefined
                }
              >
                {busy && !agents ? tr('检查中') : row.status}
              </span>
              <span className="sab-version">{row.version}</span>
              {row.action && (
                <Action
                  disabled={busy}
                  title={row.name + ' · ' + row.action}
                  onClick={() => void load(acpAgentIdFromRoute(row.id))}
                >
                  {target && row.id === acpRouteId(target) ? tr('检查中…') : row.action}
                </Action>
              )}
              {open && (
                <div className="sab-health-detail">
                  {details.map((text) => (
                    <div key={text}>{text}</div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      <p>{tr('此处版本来自宿主和协议握手。扫描不会发送模型消息。')}</p>
    </section>
  )
}
