import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import { setImmediate as tick } from 'node:timers/promises'
import { optionalClient } from '../src/client/client-state.ts'

// Load the actual entry points without launching an ACP process or a browser.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react-dom')
      return { url: 'data:text/javascript,export const createPortal=()=>{}', shortCircuit: true }
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client')
      return {
        url: 'data:text/javascript,export const Menu={}, MenuItemButton={}, Tooltip={}, Modal={}, FishLogo={}',
        shortCircuit: true,
      }
    return next(specifier, context)
  },
})
const bridge = await import('../src/client/bridge.tsx').finally(() => hooks.deregister())

function fixture() {
  const registered = new Set<string>()
  const mounted: string[] = []
  const pages: string[] = []
  const add = (key: string) => {
    assert.ok(!registered.has(key), 'duplicate UI registration ' + key)
    registered.add(key)
    return () => registered.delete(key)
  }
  const ctx = {
    inject(ids: string[], fn: (scope: Context) => void) {
      if (
        ids.some((id) =>
          ['configForms', 'locale', 'remote.schedule', 'uiConversation', 'agentBridgeNavigation'].includes(
            id,
          ),
        )
      )
        return
      fn(scope)
    },
    effect(fn: () => unknown) {
      fn()
    },
    provide(key: string, value: unknown) {
      Object.assign(scope, { [key]: value })
    },
    remote: {
      $mount({ package: pkg }: { package: string }) {
        mounted.push(pkg)
      },
      agentBridge: {},
      models: {},
      bridgeAcp: {},
    },
    get(name: string) {
      if (name === 'settingsNavigation')
        return { open: ({ section }: { section: string }) => pages.push(section) }
    },
    slots: {
      entriesOfSlot() {
        return []
      },
      inject(_name: string, fn: () => void) {
        fn()
      },
      register({ name, id, key }: { name: string; id?: string; key?: string }) {
        return add(name + '/' + (key || id || ''))
      },
    },
    inputTriggers: {
      registerSource(source: { name: string }) {
        return add('trigger/' + source.name)
      },
    },
  }
  const scope = ctx as unknown as Context
  return { registered, mounted, pages, scope }
}

test('Bridge owns the native selector, sidebar status, delegation and import independently', async () => {
  const { scope, mounted, registered, pages } = fixture()
  await bridge.apply(scope)
  assert.deepEqual(mounted, ['dsh-agent-bridge'])
  assert(!registered.has('main/dsh-agent-bridge'))
  assert(!registered.has('sidebar.panellist/dsh-agent-bridge'))
  assert(registered.has('settings.section/dsh-agent-bridge'))
  assert(registered.has('settings.section.icon/dsh-agent-bridge'))
  assert(registered.has('plugins.bundle.config/dsh-agent-bridge'))
  assert(registered.has('sidebar.session.row.trailing/agent-bridge-logo'))
  assert(registered.has('conversation.hero.options/agent-bridge-kernel'))
  assert(registered.has('trigger/bridge-thread'))
  assert(registered.has('trigger/bridge-live'))
  assert(registered.has('conversation.input.dock/bridge-live'))
  assert.equal(scope.agentBridgeMarketV1.version, 1)
  scope.agentBridgeMarketV1.open()
  assert.deepEqual(pages.splice(0), ['dsh-agent-bridge'])
  scope.agentBridgeNavigation.open('history')
  assert.deepEqual(pages, ['dsh-agent-bridge'])
})

test('optional UI navigation attaches and detaches without reloading the workspace', async () => {
  const c = new Context()
  const navigation = optionalClient(c, 'agentBridgeNavigation', (child) => child.agentBridgeNavigation)
  assert.equal(navigation.read(), undefined)
  const updates: boolean[] = []
  const off = navigation.subscribe(() => updates.push(!!navigation.read()))
  for (let attempt = 0; attempt < 2; attempt++) {
    const plugin = c.plugin({
      name: 'bridge-fixture',
      apply(scope) {
        scope.provide('agentBridgeNavigation', { open() {} })
      },
    })
    await plugin
    await tick()
    assert(navigation.read())
    await plugin.dispose()
    await tick()
    assert.equal(navigation.read(), undefined)
  }
  off()
  assert.deepEqual(updates, [true, false, true, false])
})
