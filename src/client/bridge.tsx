import { currentText, chinese, type Translator, Language, useLanguage } from './i18n.tsx'
import { useCompositionGuard } from './composition.ts'
import { Lifecycle } from './lifecycle.tsx'
import { installPermissionMenu } from './kernel-permissions.tsx'
import { installTrajectory } from './trajectory.ts'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { Action } from './action.tsx'
import { Glyph, IconAction } from './glyph.tsx'
import { marketBridge } from './market.ts'
import { draftToken } from '../shared/native-command.ts'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { installThreads } from './threads.tsx'
import { installLive } from './live.tsx'
import { ClaudeUsagePanel } from './claude-usage.tsx'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-api-settings-controller/remote'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  ISessions,
  SessionListState,
  SessionSnapshot,
} from '@deepseek-ai/dsh-api-session-controller/client'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useState, useId } from 'react'
import { MainModelMenu } from './model-menu.tsx'
import { KernelPicker } from './kernel-picker.tsx'
import { installAcpLocale } from './acp-locale.tsx'
import { installEffortLocale } from './effort-locale.tsx'
import { installNativeCommands } from './native-commands.tsx'
import { bundleName, contribution } from '../shared/bridge-remote.ts'
import { engine, followProfiles, profiles } from './profile-directory.ts'
import { names, type Engine } from '../shared/schema.ts'
import { Navigation, SettingsTip } from './navigation.tsx'
import { AgentIcon } from './icons.tsx'
import { HistoryImport } from './history.tsx'
import { Settings } from './settings.tsx'
import { clientValue, optionalClient, useComposerEntry } from './client-state.ts'
import { agentModelLabel, kernelName, type Adapter } from './kernels.ts'

// DSH unmounts row.leading whenever the row has a status. The trailing slot
// stays mounted even on hover, so use it only as a row-local anchor. Keep
// the original status, its accessible labels and other decorations intact.
export function SidebarAgent({
  sessionId,
  agent,
  tr = chinese,
}: {
  sessionId: string
  agent: Engine
  tr?: Translator
}) {
  const [cell, setCell] = useState<HTMLSpanElement | null>(null)
  const locate = useCallback(
    (anchor: HTMLSpanElement | null) => {
      if (!anchor) return
      const row = anchor.closest('[role="treeitem"][data-row-key]')
      const head = row?.getAttribute('data-row-key') === 'session:' + sessionId && row.firstElementChild
      setCell(head instanceof HTMLSpanElement && !head.contains(anchor) ? head : null)
    },
    [sessionId],
  )
  const mark = (
    <span
      className="sab-session-agent"
      role="img"
      aria-label={agent === 'external' ? tr('外部内核') : names[agent]}
    >
      <AgentIcon agent={agent} />
    </span>
  )
  return (
    <>
      <span ref={locate} hidden />
      {cell && createPortal(mark, cell)}
    </>
  )
}

declare function bundledAcp(): { inject: string[]; apply(ctx: Context): Promise<() => Promise<void>> }

export const name = bundleName
export const inject = ['slots', 'remote', 'uiWorkspace', 'sessions', 'locale']
export async function apply(ctx: Context) {
  await ctx.remote.$mount(contribution)
  ctx.provide('agentBridgeModelMenu', {
    component: (props: Omit<Parameters<typeof MainModelMenu>[0], 'refresh'>) => (
      <Language.Provider value={useLanguage(ctx)}>
        <MainModelMenu {...props} refresh={() => ctx.get('modelDirectories', false)?.refreshCatalog?.()} />
      </Language.Provider>
    ),
  })
  installPermissionMenu(ctx)
  followProfiles(ctx)
  ctx.inject(['uiConversation', 'locale'], installTrajectory)
  installAcpLocale(ctx)
  installEffortLocale(ctx)
  ctx.inject(['configForms'], (scope) => {
    scope.effect(() =>
      scope.configForms.whileServed([bundleName], () => {
        const fiber = scope.plugin(bundledAcp())
        return () => {
          void fiber.dispose()
        }
      }),
    )
  })
  ctx.inject(['remote.agentBridge'], (scope) => {
    const remote = scope.remote.agentBridge
    let currentSession: string | undefined
    const invalidateCommands = installNativeCommands(scope, remote)
    installThreads(scope, remote)
    installLive(scope, remote)
    const adapter = optionalClient(scope, 'remote.bridgeAcp', (child) => child.remote.bridgeAcp as Adapter)
    const open = (id: string) =>
      scope.uiWorkspace.openSession(id as Parameters<typeof scope.uiWorkspace.openSession>[0])
    scope.inject(['remote.models'], (child) => {
      const pages = clientValue(0)
      const refresh = clientValue(0)
      child.slots.inject('settings.section.icon', () =>
        child.slots.register(
          { name: 'settings.section.icon', id: bundleName },
          function Mark({ size }: { size: number }) {
            return (
              <SettingsTip label={useLanguage(child)('管理内核、账号和历史会话')}>
                <svg
                  width={size}
                  height={size}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="5" y="5" width="14" height="14" rx="3" />
                  <path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3M9 10l2 2-2 2m4 0h2" />
                </svg>
              </SettingsTip>
            )
          },
        ),
      )
      child.slots.inject('settings.section', () =>
        child.slots.register(
          {
            name: 'settings.section',
            id: bundleName,
            order: 35,
            label: () => currentText(child)('Agent 内核'),
          },
          function BridgeSettings({ close }: PropsRuntime<'settings.section'>) {
            const tr = useLanguage(child)
            const composition = useCompositionGuard()
            const tab = pages.useValue()
            // Open lazily so visiting history alone never starts a settings scan.
            // Retain both panels only for the lifetime of this DSH settings window.
            const [first, setFirst] = useState<number | null>(tab)
            useEffect(() => {
              if (tab !== first) setFirst(null)
            }, [tab, first])
            const revision = refresh.useValue()
            const id = useId()
            useEffect(() => () => pages.publish(0), [])
            return (
              <Language.Provider value={tr}>
                <div className="sab-frame" {...composition}>
                  <Navigation
                    title={tr('Agent 内核')}
                    labels={[tr('内核设置'), tr('历史会话')]}
                    id={id}
                    tab={tab}
                    select={pages.publish}
                  />
                  <div
                    role="tabpanel"
                    id={id + 0}
                    aria-labelledby={id + 'tab0'}
                    hidden={tab !== 0}
                    tabIndex={0}
                  >
                    <div className="sab sab-home">
                      {(tab === 0 || first !== 1) && (
                        <Settings
                          zh={tr.zh}
                          form={child.get('configForms', false)?.get(bundleName)}
                          revision={revision}
                          remote={remote}
                          adapter={adapter.read}
                          subscribe={adapter.subscribe}
                          catalog={() => child.remote.models.catalog()}
                        />
                      )}
                    </div>
                  </div>
                  <div
                    role="tabpanel"
                    id={id + 1}
                    aria-labelledby={id + 'tab1'}
                    hidden={tab !== 1}
                    tabIndex={0}
                  >
                    <div className="sab sab-home sab-dashboard">
                      {(tab === 1 || first !== 0) && (
                        <HistoryImport
                          preferred={currentSession}
                          remote={remote}
                          open={(sid) => {
                            if (pages.read() !== 1) return
                            close()
                            open(sid)
                          }}
                        />
                      )}
                    </div>
                  </div>
                </div>
              </Language.Provider>
            )
          },
        ),
      )
      const navigation = {
        open(page: 'history' | 'settings') {
          pages.publish(page === 'settings' ? 0 : 1)
          child.get('settingsNavigation')?.open({ section: bundleName })
        },
      }
      child.provide('agentBridgeNavigation', navigation)
      child.slots.inject('sidebar.workspaces.header.action', () =>
        child.slots.register(
          { name: 'sidebar.workspaces.header.action', id: 'agent-bridge-history', order: 30 },
          function HistoryAction() {
            const label = useLanguage(child).zh ? '从本机历史继续' : 'Continue from local history'
            return (
              <IconAction
                name="history"
                className="sab-icon sab-history-entry"
                label={label}
                onClick={() => navigation.open('history')}
                style={{ width: 28, height: 28, display: 'grid', placeItems: 'center' }}
              />
            )
          },
        ),
      )
      child.slots.inject('plugins.bundle.config', () =>
        child.slots.register({ name: 'plugins.bundle.config', key: bundleName }, function PluginSettings() {
          const tr = useLanguage(child)
          return (
            <Language.Provider value={tr}>
              <div className="sab sab-plugin-settings">
                <Action
                  title={tr('管理本机内核、账号和默认模型，或导入历史会话')}
                  className="main"
                  type="button"
                  onClick={() => navigation.open('settings')}
                >
                  <Glyph name="设置" />
                  {tr('打开 Agent 内核')}
                </Action>
                <Lifecycle remote={remote} locale={child.get('locale', false)} />
              </div>
            </Language.Provider>
          )
        }),
      )
      child.provide(
        'agentBridgeMarketV1',
        marketBridge(remote, navigation, () => {
          invalidateCommands()
          refresh.publish(refresh.read() + 1)
        }),
      )
    })
    scope.slots.inject('conversation.session.panel.section', () =>
      scope.slots.register(
        {
          name: 'conversation.session.panel.section',
          id: 'bridge-claude-usage',
          order: 30,
          label: () => 'Claude Code · Agent Bridge',
        },
        function Usage({
          sessionId,
          useSessions,
          useSession,
        }: PropsRuntime<'conversation.session.panel.section'>) {
          const selection = useSessions(
            (s: SessionListState) => s.byId[sessionId]?.projectionValues?.modelSelection,
          )
          const tr = useLanguage(scope)
          const running = useSession((s: SessionSnapshot) => s.running)
          profiles.useValue()
          const provider = selection?.lastUsed?.provider ?? selection?.next?.provider
          if (!provider || engine(provider) !== 'claude') return null
          return (
            <Language.Provider value={tr}>
              <ClaudeUsagePanel
                key={sessionId + ':' + provider}
                remote={remote}
                sid={sessionId}
                running={running}
              />
            </Language.Provider>
          )
        },
      ),
    )
    scope.inject(['modelDirectories'], (child) => {
      for (const name of ['conversation.hero.options', 'conversation.input.left'] as const) {
        const hero = name === 'conversation.hero.options'
        child.slots.inject(name, () =>
          child.slots.register(
            { name, id: 'agent-bridge-kernel', order: hero ? -100 : 1 },
            function Picker({ sessionId, useSession, useAccess }: PropsRuntime<typeof name>) {
              const tr = useLanguage(child)
              const subagent = useSession((s: SessionSnapshot) => s.subagent)
              const blank = useSession((s: SessionSnapshot) => s.blank)
              const locked = useSession(
                (s: SessionSnapshot) =>
                  s.removed || s.running || s.awaitingFirstTurn || s.pendingSubmissions.length > 0,
              )
              const model = useComposerEntry(child, 'conversation.input.model')
              const permission = useComposerEntry(child, 'conversation.input.permission')
              const allowed = useAccess('session/selectModel')
              useEffect(() => {
                if (subagent || hero !== blank) return
                currentSession = sessionId
                return () => {
                  if (currentSession === sessionId) currentSession = undefined
                }
              }, [sessionId, subagent, blank])
              if (subagent || !allowed || hero !== blank) return null
              const local = (scope.sessions as unknown as ISessions).scope(sessionId)
              return (
                <Language.Provider value={tr}>
                  <KernelPicker
                    key={sessionId}
                    hasModelEntry={!!model}
                    fallbackPermissions={permission?.registrant !== 'acp-native-permission'}
                    settings={() => scope.get('agentBridgeNavigation', false)?.open('settings')}
                    sid={sessionId}
                    session={(scope.sessions as unknown as ISessions).binding(sessionId)?.session}
                    input={local?.get('conversation', false)?.input.for(local)?.state}
                    blank={blank}
                    locked={locked}
                    actions={{
                      remote,
                      open,
                      zh: tr.zh,
                      async summarize(token) {
                        const binding = (scope.sessions as unknown as ISessions).binding(sessionId)
                        if (!binding) return false
                        const text = /^zh/i.test(scope.get('locale', false)?.getLocale().active ?? 'en')
                          ? '仅汇总委派结果，勿重复执行。'
                          : 'Summarize the delegated results only. Do not repeat any tasks.'
                        return (
                          await binding.session.prompt(
                            [{ type: 'text', text }],
                            'queue',
                            undefined,
                            token as SessionRequestId,
                          )
                        ).ok
                      },
                      openChild(parent, childId, continuable) {
                        scope.uiWorkspace.openSession({
                          parentSessionId: parent as typeof sessionId,
                          childSessionId: childId as typeof sessionId,
                          mode: continuable ? 'continuable' : 'one-shot',
                        })
                      },
                      async compact(provider) {
                        const binding = (scope.sessions as unknown as ISessions).binding(sessionId)
                        const current = child.modelDirectories.directoryFor(sessionId).store.getSnapshot()
                        if (!binding || current.pending || current.current?.provider !== provider)
                          return false
                        const confirmation = await remote.session({
                          action: 'read',
                          sid: sessionId,
                          provider,
                        })
                        if (
                          !confirmation.ok ||
                          !confirmation.value?.runtime?.compact ||
                          !confirmation.value.runtime.directory ||
                          (scope.sessions as unknown as ISessions).binding(sessionId) !== binding ||
                          child.modelDirectories.directoryFor(sessionId).store.getSnapshot().current
                            ?.provider !== provider
                        )
                          return false
                        return (
                          await binding.session.prompt(
                            [{ type: 'text', text: draftToken('compact') }],
                            'queue',
                            undefined,
                            ('bridge-command-' +
                              crypto.randomUUID() +
                              '.' +
                              confirmation.value.runtime.directory) as SessionRequestId,
                          )
                        ).ok
                      },
                      quote(text) {
                        const local = (scope.sessions as unknown as ISessions).scope(sessionId)
                        const input = local?.get('conversation')?.input.for(local)
                        if (!input?.insertQuote(text)) return false
                        input.focus()
                        return true
                      },
                      insert(ref) {
                        const local = (scope.sessions as unknown as ISessions).scope(sessionId)
                        const input = local?.get('conversation')?.input.for(local)
                        if (!input?.addReferences([ref])) return false
                        input.focus()
                        return true
                      },
                    }}
                    adapter={adapter.read}
                    directory={child.modelDirectories.directoryFor(sessionId)}
                  />
                </Language.Provider>
              )
            },
          ),
        )
      }
    })
    scope.slots.inject('sidebar.session.row.trailing', () =>
      scope.slots.register(
        { name: 'sidebar.session.row.trailing', id: 'agent-bridge-logo', order: 10 },
        function Logo({ sessionId, useSessions }: PropsRuntime<'sidebar.session.row.trailing'>) {
          const provider = useSessions(
            (s: SessionListState) => s.byId[sessionId]?.projectionValues?.modelSelection?.next?.provider,
          )
          profiles.useValue()
          return <SidebarAgent tr={useLanguage(scope)} sessionId={sessionId} agent={engine(provider ?? '')} />
        },
      ),
    )
    scope.slots.inject('sidebar.session.row.hover', () =>
      scope.slots.register(
        { name: 'sidebar.session.row.hover', id: 'agent-bridge-label', order: 10 },
        function Label({ sessionId, useSessions }: PropsRuntime<'sidebar.session.row.hover'>) {
          profiles.useValue()
          const tr = useLanguage(scope)
          const m = useSessions(
            (s: SessionListState) => s.byId[sessionId]?.projectionValues?.modelSelection?.next,
          )
          return (
            <span>
              {kernelName(m?.provider ?? '', undefined, tr)} ·{' '}
              {m ? (agentModelLabel(m.provider, m.model, tr) ?? m.model) : tr('默认模型')}
            </span>
          )
        },
      ),
    )
  })
}
