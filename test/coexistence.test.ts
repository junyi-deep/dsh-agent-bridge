import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { registerHooks } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import type { SlotCore } from '@deepseek-ai/dsh-client-ui-slots/client'

// Use the host registry itself, including its batched winner notifications.
// Only the browser-only primitives have no render target here.
const registry = '@deepseek-ai/dsh-client-ui-slots/src/client/index.ts'
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client')
      return {
        url: 'data:text/javascript,export const Tooltip={},IconTerminalOutlineMedium={}',
        shortCircuit: true,
      }
    return next(specifier, context)
  },
})
const { SlotCore: Registry } = await import(registry)
const ui = '../vendor/acp/src/client/ui/'
const { installMemberModelPickerGuard } = await import(ui + 'member-model-picker.ts')
const { installNativePermissionControl } = await import(ui + 'native-permission-control.ts')
hooks.deregister()

for (const target of ['permission', 'model']) {
  test('only the elected ' + target + ' control renders across plugin failures and reloads', async () => {
    const name = 'conversation.input.' + target
    const slots: SlotCore = new Registry()
    const add = (options: object) => slots.register(options as never, () => null)
    add({ name: 'root', children: { [name]: { kind: 'single', scope: 'session' } } })
    const module =
      '@deepseek-ai/dsh-client-ui-' + (target === 'model' ? 'model-selection' : 'permission-presets')
    add({ name, module, registrant: 'stock' })
    const winner = () => {
      const entries = slots.entriesOfSlot(name)
      assert.equal(entries.length, 1)
      return entries[0]!
    }
    let stop: VoidFunction
    Object.assign(slots, {
      inject: (_key: string, mount: () => VoidFunction) => {
        stop = mount()
      },
    })
    const setup = () => {
      const ctx = { slots, get: () => ({ component: () => null }) } as unknown as Context
      if (target === 'model') installMemberModelPickerGuard(ctx, {}, {}, null, null, {})
      else installNativePermissionControl(ctx, {}, {})
    }
    const other = () => add({ name, priority: -2, registrant: 'other' })
    const remove = other()
    setup()
    assert.equal(winner().registrant, 'other')
    slots.reportEntryError(name, winner(), Error('render'), { abdicate: true })
    await tick()
    assert.match(winner().registrant!, /^acp-/)
    stop!()
    assert.equal(winner().registrant, 'stock')
    setup()
    assert.match(winner().registrant!, /^acp-/)
    remove()
    const release = other()
    await tick()
    assert.equal(winner().registrant, 'other')
    release()
    await tick()
    assert.match(winner().registrant!, /^acp-/)
    stop!()
    assert.equal(winner().registrant, 'stock')
  })
}
