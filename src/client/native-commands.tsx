import { currentText } from './i18n.tsx'
import { isBridgeProvider } from './profile-directory.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { CommandClaim, InputTriggerSource } from '@deepseek-ai/dsh-client-input-trigger/client'
import type { ISessions, SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PromptContentPart, SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '../../lib/acp/lib/typert.remote-client.js'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import { engine } from './profile-directory.ts'
import { draftToken, draftName, commandToken, nativeSpelling, parseToken } from '../shared/native-command.ts'
import { kernelName } from './kernels.ts'
import { MenuCaption } from './choice.tsx'
import { AgentIcon } from './icons.tsx'
import { directoryFor, searchCommands, type NativeEntry } from './native-directory.ts'

const refused = (text: string) => ({ kind: 'error' as const, text })
const changed = '会话或内核已切换，请删除命令标签并重新选择。'

export function installNativeCommands(ctx: Context, remote: BridgeRemote) {
  const listeners = new Set<() => void>()
  ctx.inject(['inputTriggers', 'modelDirectories', 'remote.bridgeAcp', 'locale'], (scope) => {
    const sessions = scope.sessions as unknown as ISessions
    const acp = scope.remote.bridgeAcp
    const directory = (id: SessionId) => scope.modelDirectories.directoryFor(id)
    const current = (id: SessionId) => {
      const binding = sessions.binding(id)
      if (!binding || sessions.subagentAddress(id)) return
      const state = directory(id).store.getSnapshot()
      const provider = state.current?.provider
      if (!provider || !isBridgeProvider(provider) || state.pending || state.status === 'selecting') return
      return { binding, provider, model: state.current?.model }
    }
    let cache = new WeakMap<
      SessionBinding,
      { provider: string; until: number; items: Promise<NativeEntry[]> }
    >()
    const invalidate = () => {
      cache = new WeakMap()
    }
    scope.on('locale/change', invalidate)
    scope.effect(() => {
      listeners.add(invalidate)
      return () => {
        listeners.delete(invalidate)
      }
    })
    const read = (binding: SessionBinding, provider: string, fresh = false) => {
      const prior = cache.get(binding)
      if (!fresh && prior?.provider === provider && prior.until > Date.now()) return prior.items
      const sid = binding.sessionId
      const items = Promise.all([
        acp.agentSessionSnapshot(sid).catch(() => undefined),
        remote.commandPreview({ sid, provider }).catch(() => undefined),
      ]).then(([snapshot, local]) => {
        if (!local?.ok || !local.value) return []
        return directoryFor(
          sid,
          provider,
          snapshot?.ok ? snapshot.value : undefined,
          local.value,
          /^zh(?:-|$)/i.test(scope.locale.getLocale().active),
        )
      })
      cache.set(binding, { provider, until: Date.now() + 1500, items })
      return items
    }
    const picked = new WeakMap<
      SessionBinding,
      { provider: string; model?: string; name: string; connection?: string }
    >()
    const claim = (id: SessionId, value: string): CommandClaim | undefined => {
      const name = draftName(value) ?? parseToken(value)?.name
      if (!name) return
      const token = draftToken(name)
      const binding = sessions.binding(id)
      const proof = binding && picked.get(binding)
      const provider = proof?.provider ?? current(id)?.provider ?? ''
      const connection = proof?.connection
      return {
        name: token.slice(1),
        token: token + ' ',
        attachments: true,
        hint: kernelName(provider, undefined, currentText(scope)) + ' · ' + nativeSpelling(provider, name),
        async submit(args, actx, attachments) {
          if (!proof || proof.name !== name || !binding || picked.get(binding) !== proof)
            return refused(currentText(scope)(changed))
          const selected = current(id)
          if (
            !selected ||
            selected.provider !== provider ||
            selected.model !== proof.model ||
            sessions.sessionOf(actx) !== selected.binding.session
          )
            return refused(currentText(scope)(changed))
          try {
            const items = await read(selected.binding, provider, true)
            const now = current(id)
            if (
              !now ||
              now.provider !== provider ||
              now.model !== proof.model ||
              now.binding !== selected.binding ||
              sessions.sessionOf(actx) !== now.binding.session
            )
              return refused(currentText(scope)(changed))
            const item = items.find((x) => x.name === name)
            if (item?.ambiguous) return refused(currentText(scope)('同名技能无法指定来源，请先在内核中停用重复项。'))
            if (!connection) return refused(currentText(scope)('本地预览尚未加载。连接内核后请重新选择。'))
            if (!item || connection !== item.connection)
              return refused(currentText(scope)('当前连接的命令目录已变化，请重新选择。'))
            if (engine(provider) === 'codex' && name === 'compact' && (args.trim() || attachments.length))
              return refused(currentText(scope)('当前内核压缩不接受参数或附件，请移除后重试。'))
            const text = token + (args ? ' ' + args : '')
            const requestId = ('bridge-command-' + crypto.randomUUID() + '.' + connection) as SessionRequestId
            const result = await now.binding.session.prompt(
              [{ type: 'text', text }, ...(attachments as readonly PromptContentPart[])],
              'queue',
              undefined,
              requestId,
            )
            return result.ok ? { kind: 'success' } : refused(currentText(scope)('命令未发送，草稿已保留。'))
          } catch {
            return refused(currentText(scope)('命令未发送，请检查内核连接。'))
          }
        },
      }
    }
    const source: InputTriggerSource = {
      trigger: '/',
      name: 'bridge-native-command',
      showGroupTitle: false,
      order: -1,
      async candidates({ sessionId }, { position, query, signal }) {
        if (position !== 'leading' || signal.aborted) return []
        const selected = current(sessionId)
        if (!selected) return []
        const { binding, provider } = selected
        const items = await read(binding, provider)
        const now = current(sessionId)
        if (signal.aborted || now?.binding !== binding || now.provider !== provider) return []
        const tr = currentText(scope)
        const brand = kernelName(provider, undefined, tr)
        return searchCommands(items, provider, query).map((item, index) => {
          const name = nativeSpelling(provider, item.name)
          const description = [
            item.kind === 'skill' ? tr('技能') : '',
            item.skillSource,
            item.ambiguous ? tr('同名技能无法指定来源，请先在内核中停用重复项。') : '',
            item.inputHint,
            item.description,
          ]
            .filter(Boolean)
            .join(' · ')
          return {
            name,
            description,
            icon: () => (
              <MenuCaption label={name} hint={[name, description].filter(Boolean).join(' · ')}>
                <AgentIcon agent={engine(provider)} />
              </MenuCaption>
            ),
            value: JSON.stringify([commandToken(provider, item.name), item.connection, index]),
            section: brand + (item.connection ? tr(' · 命令与技能') : tr(' · 本地预览')),
          }
        })
      },
      onPick({ session, candidate }) {
        const selected = current(session.sessionId)
        if (!candidate.value) return 'handled'
        const [token, connection] = JSON.parse(candidate.value) as [string, string | null]
        const route = parseToken(token)
        if (!selected || !route || route.provider !== selected.provider) return 'handled'
        picked.set(selected.binding, { ...route, model: selected.model, connection: connection ?? undefined })
        return { claim: claim(session.sessionId, draftToken(route.name))! }
      },
      async matchClaim({ sessionId }, token) {
        return claim(sessionId, token)
      },
      async matchEnter({ sessionId }, line) {
        const item = claim(sessionId, line.split(/\s/u, 1)[0]!)
        return item ? { claim: item } : undefined
      },
      lexicon: () => [],
      subscribeLexicon({ sessionId }, changed) {
        const binding = sessions.binding(sessionId)
        if (!binding || sessions.subagentAddress(sessionId)) return () => {}
        const store = directory(sessionId).store
        let provider = store.getSnapshot().current?.provider
        return store.subscribe(() => {
          const next = store.getSnapshot().current?.provider
          if (next !== provider) {
            provider = next
            cache.delete(binding)
            changed()
          }
        })
      },
    }
    scope.effect(() => scope.inputTriggers.registerSource(source))
  })
  return () => {
    for (const clear of listeners) clear()
  }
}
