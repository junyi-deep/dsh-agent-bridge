import assert from 'node:assert/strict'
import test from 'node:test'
import { fallbackUsage, pressureOf } from '../src/client/context-meter.ts'
import type { BridgeRuntimeView } from '../src/host/bridge-runtime.ts'
import { aboveBudget } from '../src/host/context-budget.ts'

const savedUsage = { used: 99, size: 100 }
const usage = { used: 20473, size: 262144 }
const runtime: BridgeRuntimeView = { turn: 'idle', followup: 'none', steering: false, compact: true, usage }

test('DSH owns complete context readings including zero and projected-only values', () => {
  for (const pressure of [
    { projectedTokens: 0, contextWindow: 8192 },
    { pressureTokens: 3000, contextWindow: 8192 },
    { projectedTokens: 400, pressureTokens: 2800, contextWindow: 8192 },
  ]) {
    assert.equal(fallbackUsage(pressure, { runtime, savedUsage }), undefined)
    assert.equal(fallbackUsage(pressure, { runtime: null, savedUsage }), undefined)
  }
})

test('incomplete context data leaves one live reading or an idle-only historical reading', () => {
  for (const pressure of [
    undefined,
    null,
    {},
    { projectedTokens: 10 },
    { contextWindow: 1000 },
    { pressureTokens: 10, contextWindow: 0 },
    { projectedTokens: NaN, contextWindow: 1000 },
  ]) {
    assert.equal(fallbackUsage(pressure, { runtime, savedUsage }), usage)
    assert.equal(fallbackUsage(pressure, { runtime: null, savedUsage }), savedUsage)
    assert.equal(
      fallbackUsage(pressure, { runtime: { ...runtime, turn: 'running', usage: undefined }, savedUsage }),
      undefined,
    )
    assert.equal(fallbackUsage(pressure, { runtime: null }), undefined)
  }
  assert.equal(aboveBudget({ ...runtime, turn: 'finished' }, 80), false)
  assert.equal(aboveBudget(null, 80), false)
})

test('a missing context pressure projection keeps the session panel available', () => {
  const missing = {
    projections: {
      faceOf: () => {
        throw Error('unregistered')
      },
    },
  } as unknown as Parameters<typeof pressureOf>[0]
  const face = pressureOf(missing)
  assert.equal(face, pressureOf())
  assert.equal(face.getSnapshot(), undefined)
  face.subscribe(() => assert.fail('not subscribed'))()
})
