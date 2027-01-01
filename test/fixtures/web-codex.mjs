// Disposable App Server peer. Only synthetic prompts in the isolated Web test
// are recorded, together with the actual CLI account and native thread ID.
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('codex-cli 0.180.0')
  process.exit(0)
}
if (args.join(' ') === 'login status') {
  if (existsSync(new URL('./signed-out', import.meta.url))) process.exit(1)
  console.log('Logged in using ChatGPT')
  process.exit(0)
}
if (args.join(' ') === 'login' && process.env.CODEX_HOME) process.exit(0)
if (args[0] !== 'app-server') process.exit(1)
if (args.includes('--help')) {
  console.log('Usage: codex app-server --listen stdio://')
  process.exit(0)
}
const log = new URL('./requests.jsonl', import.meta.url)
const emit = (value) => console.log(JSON.stringify(value))
const model = 'web-probe'
let approvalPolicy = 'on-request',
  sandbox = { type: 'readOnly', networkAccess: false }
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result: answer } = JSON.parse(line)
  if (id === 'restart-approval') {
    appendFileSync(new URL('./decisions.jsonl', import.meta.url), JSON.stringify(answer ?? {}) + '\n')
    continue
  }
  if (id == null) continue
  const result = (value) => emit({ id, result: value })
  if (method === 'thread/start' || method === 'thread/resume')
    result({ approvalPolicy, sandbox, thread: { id: params.threadId || randomUUID(), turns: [] }, model })
  else if (method === 'skills/list')
    result({ data: [{ skills: ['user', 'repo'].map(scope => ({ scope, name: 'webqa', description: 'QA' })) }] })
  else if (method === 'model/list')
    result({ data: [{ model }, { model: 'web-large' }, { model: 'web-fast' }, { model: 'web-small' }, ...Array.from({length: 16}, (_, i) => ({model: 'scroll-' + (i + 1)}))] })
  else if (method === 'thread/settings/update') {
    approvalPolicy = params.approvalPolicy ?? approvalPolicy
    sandbox = params.sandboxPolicy ?? sandbox
    result({})
    emit({
      method: 'thread/settings/updated',
      params: { threadId: params.threadId, threadSettings: { approvalPolicy, sandboxPolicy: sandbox } },
    })
  } else if (method === 'turn/interrupt') {
    result({})
    emit({
      method: 'turn/completed',
      params: { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } },
    })
  } else if (method === 'turn/start') {
    const { threadId, input } = params
    const turnId = randomUUID()
    const item = { id: 'reused-shell', type: 'commandExecution', command: 'fixture', cwd: process.cwd() }
    const text = 'Web-reply-' + turnId
    appendFileSync(
      log,
      JSON.stringify({
        account: process.env.CODEX_HOME,
        approvalPolicy,
        sandbox,
        threadId,
        model: params.model,
        input,
        text,
      }) + '\n',
    )
    const event = (method, data) => emit({ method, params: { turnId, threadId, ...data } })
    result({ turn: { id: turnId } })
    event('turn/started', { turn: { id: turnId } })
    if (input.some((part) => part.text?.trim() === 'web-hold')) {
      event('item/agentMessage/delta', { itemId: randomUUID(), delta: 'Web pending response' })
      continue
    }
    const approval = input.some((part) => part.text?.trim() === 'web-approval')
    if (approval) {
      item.id = randomUUID()
      event('item/agentMessage/delta', { itemId: randomUUID(), delta: 'Web pending response' })
      const trigger = new URL('./ask-for-approval', import.meta.url)
      for (let i = 0; i < 300 && !existsSync(trigger); i++) await wait(50)
    }
    event('item/started', { item })
    if (approval) {
      emit({
        id: 'restart-approval',
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId,
          turnId,
          itemId: item.id,
          command: item.command,
          cwd: item.cwd,
          availableDecisions: ['accept', 'acceptForSession', 'decline'],
        },
      })
      continue
    }
    const status =
      JSON.stringify(input).includes('Beta no history') && !JSON.stringify(input).includes('Back on Alpha')
        ? 'failed'
        : 'completed'
    const complete = () => event('item/completed', { item: { ...item, status, aggregatedOutput: 'receipt' } })
    if (status !== 'failed') complete()
    if (JSON.stringify(input).includes('web-child-test')) {
      const child = randomUUID()
      event('item/completed', {
        item: {
          type: 'collabAgentToolCall',
          id: randomUUID(),
          tool: 'spawnAgent',
          senderThreadId: threadId,
          receiverThreadIds: [child],
          agentsStates: { [child]: { status: 'completed', message: 'Web child answer' } },
        },
      })
    }
    event('item/completed', { item: { type: 'agentMessage', id: randomUUID(), text } })
    event('turn/completed', { turn: { id: turnId, status: 'completed' } })
    if (status === 'failed') setTimeout(complete, 350)
  } else result({})
}
