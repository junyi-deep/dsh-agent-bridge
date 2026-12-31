// Keep DSH in charge of admitting and recording every message. Both pinned
// agents implement atomic refusal of an idle steer but omit that detail in
// initialize. Enabling steering without also sending the opt-in can start an
// unowned prompt and cause DSH to send the same message a second time.
import assert from 'node:assert/strict'
export function advertiseAtomicSteering(source) {
  assert.match(source, /params\._meta\?\.steering\?\.idleBehavior === "promptRequired"/)
  assert.match(source, /outcome: "promptRequired", reason: "noRunningTurn"/)
  assert.match(source, /outcome: "injected"/)
  const capability = /steering:\s*\{\s*supported: true,?\s*\}/g
  assert.equal(source.match(capability)?.length, 1, 'Unexpected steering capability declaration')
  return source.replace(capability, 'steering: { supported: true, idleBehavior: "promptRequired" }')
}

