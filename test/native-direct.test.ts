import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk/unstable'
import type { AcpSessionNotification } from '#bridge-acp'
import { nativeSpec } from './fixtures/native.ts'
import { registerHooks } from 'node:module'

const guard = registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('@agentclientprotocol/')) throw Error('ACP is unavailable')
    return next(name, context)
  },
})
test.after(() => guard.deregister())
const { openKernelConnection } = await import('#bridge-acp')
const { nativeDriver } = await import('../src/host/native/index.ts')

const id = '8a29a291-156f-4d5e-8ded-104c1d110ee5'
const child = '8a29a291-156f-4d5e-8ded-104c1d110ee6'
const cursor = '8a29a291-156f-4d5e-8ded-104c1d110ee7'

// Real NDJSON pipes with deterministic CLI replies. Fixtures refuse a
// launch through either external ACP executable and never call the network.
const fixture = String.raw`
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
const args = process.argv.slice(2)
const codex = args[0] === 'app-server'
const arg = name => args[args.indexOf(name) + 1]
const id = codex ? '${id}' : arg('--session-id') ?? arg('--resume')
const child = '${child}'
const cursor = '${cursor}'
const tool = { id:'tool', type:'commandExecution', command:'fixture', cwd:process.cwd() }
let effort = 'medium', listed = 0
let input
const emit = packet => console.log(JSON.stringify(packet))
const event = (method,params={}) => emit({ method, params:{threadId:id,turnId:'turn',...params} })
const end = status => event('turn/completed',{turn:{id:'turn',status}})
function claude(packet) { emit({session_id:id,...packet}) }
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line), p = m.params ?? {}, result = value => emit({ id:m.id, result:value })
  if (codex) {
    if (m.method === 'initialize') { assert.ok(p.clientInfo); result({}); continue }
    if (m.method === 'initialized') continue
    if (m.method === 'thread/resume' && p.threadId !== id) {
      emit({id:m.id,error:{code:-32600,message:'do not expose TEST_SECRET',data:{type:'modelProviderMismatch',secret:'TEST_SECRET'}}})
      continue
    }
    if (m.method === 'thread/start' || m.method === 'thread/resume' || m.method === 'thread/fork') {
      assert.match(p.config.mcp_servers.fixture.url,/127\.0\.0\.1/)
      const fork = m.method === 'thread/fork'
      result({thread:{id:fork?child:id,turns:fork?[{id:p.lastTurnId}]:[]},model:'m'})
    } else if (m.method === 'model/list') {
      if (!listed++) { emit({id:m.id,error:{code:-32603,message:'temporary inventory failure'}}); continue }
      if (p.cursor === 'more') { result({data:[{model:'extra'},{model:'ignored', hidden:true}]}); continue }
      result({nextCursor:'more',data:[{model:'m',defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]})
    } else if (m.method === 'turn/start') {
      input = p.input[0].text
      if(input==='unknown') {
        emit({id:m.id,error:{code:-32603,message:'TEST_SECRET'}})
        continue
      }
      result({turn:{id:'turn'}})
      event('turn/started',{turn:{id:'turn'}})
      if (input==='novel-tools') {
        event('item/completed',{item:{id:'dynamic',type:'dynamicToolCall',tool:'vendor_custom',success:false}})
        event('item/completed',{item:{id:'novel',type:'futureToolCall',tool:'mystery'}})
        event('item/completed',{item:{id:'metadata',type:'futureMetadata',tool:'ignored'}})
        event('item/completed',{item:{id:'shell-no-status',type:'commandExecution',command:'fixture'}})
        end('completed')
        continue
      }
      event('item/started',{item:tool})
      emit({id:'question',method:'item/commandExecution/requestApproval',
        params:{threadId:id,turnId:'turn',itemId:'tool',command:'fixture'}})
    } else if (m.method === 'turn/interrupt') {
      assert.equal(p.turnId,'turn')
      result({}); end('interrupted')
    } else if (m.method === 'thread/compact/start') {
      result({}); event('turn/started',{turn:{id:'turn'}})
      event('item/completed',{item:{type:'contextCompaction',id:'compact'}})
      end('completed')
    } else if (m.id === 'question') {
      assert.equal(m.result.decision,input==='allow'?'accept':'decline')
      if (input === 'cancel') continue
      event('item/completed',{item:{...tool,status:input==='deny'?'declined':'completed',aggregatedOutput:'receipt'}})
      event('item/completed',{item:{type:'collabAgentToolCall',tool:'spawnAgent',id:'agent',senderThreadId:id,
        receiverThreadIds:[child],agentsStates:{[child]:{status:'completed',message:'child-result'}}}})
      event('item/agentMessage/delta',{threadId:'different',itemId:'wrong',delta:'wrong-session'})
      event('item/agentMessage/delta',{itemId:'text',delta:'answer'})
      event('item/completed',{item:{type:'agentMessage',id:'text',text:'answer'}})
      event('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:10},modelContextWindow:100}})
      end('completed')
    } else result({})
  } else {
    assert.equal(arg('--output-format'),'stream-json')
    assert.equal(arg('--permission-prompt-tool'),'stdio')
    if (m.type === 'control_request') {
      const request = m.request
      if(request.subtype==='mcp_set_servers') assert.match(request.servers.fixture.url,/127\.0\.0\.1/)
      if(request.subtype==='initialize' && args.includes('--resume') && arg('--resume')===child) {
        claude({type:'result',subtype:'error_during_execution',is_error:true,result:'TEST_SECRET'})
        continue
      }
      if(request.subtype==='initialize' && args.includes('--fork-session')) assert.equal(arg('--resume-session-at'),cursor)
      if(request.subtype==='apply_flag_settings'){
        assert.equal(request.settings.ultracode,true)
        if(request.settings.effortLevel!=='low') effort=request.settings.effortLevel
      }
      emit({type:'control_response',response:{subtype:'success',request_id:m.request_id,
        response:{applied:{effort,ultracodeRequested:true},models:[{value:'m',supportsEffort:true,supportedEffortLevels:['medium','high','low']}],commands:[{name:'compact'}],secret:'TEST_SECRET'}}})
      if(request.subtype==='interrupt') claude({type:'result',subtype:'error_during_execution',is_error:true})
    } else if (m.type === 'user') {
      input = m.message.content[0].text
      if(input==='unknown') process.exit(17)
      if(input==='/compact') {
        claude({type:'system',subtype:'status',status:'compacting'})
        claude({type:'system',subtype:'compact_boundary'})
        claude({type:'result',subtype:'success'}); continue
      }
      if(input==='unknown-child') {
        emit({type:'control_request', request_id:'permission',request:{subtype:'can_use_tool',
          tool_use_id:'child-tool',agent_id:'not-announced',tool_name:'Write',input:{}}})
        continue
      }
      claude({type:'assistant',message:{content:[{type:'tool_use',name:'Bash',id:'tool',input:{command:'fixture'}}]}})
      emit({type:'control_request',request_id:'permission',
        request:{subtype:'can_use_tool',tool_name:'Bash',tool_use_id:'tool',input:{command:'fixture'}}})
    } else if(m.type==='control_response') {
      if(input==='unknown-child') {
        assert.equal(m.response.response.behavior,'deny')
        claude({type:'result',subtype:'success',result:'denied'})
        continue
      }
      assert.equal(m.response.response.behavior,input==='allow'?'allow':'deny')
      if(input==='cancel') continue
      claude({type:'user',message:{content:[{type:'tool_result',tool_use_id:'tool',content:'receipt',is_error:input==='deny'}]}})
      claude({type:'assistant',message:{content:[{type:'tool_use',name:'Agent',id:'delegate',input:{prompt:'task'}}]}})
      claude({type:'assistant',parent_tool_use_id:'delegate',message:{id:'child-msg',content:[{type:'text',text:'child-result'}]}})
      claude({type:'user',message:{content:[{type:'tool_result',tool_use_id:'delegate',content:'child-result'}]}})
      claude({type:'stream_event',event:{type:'message_start',message:{id:'text'}}})
      claude({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'answer'}}})
      claude({type:'assistant',uuid:cursor,message:{id:'text',content:[{type:'text',text:'answer'}],usage:{input_tokens:9,output_tokens:1}}})
      claude({type:'result',subtype:'success',result:'answer',modelUsage:{m:{contextWindow:100}}})
    }
  }
}
`

async function launch(t: TestContext, kernel: 'claude' | 'codex', peer = fixture) {
  const cwd = await mkdtemp(join(tmpdir(), 'bridge native '))
  const script = join(cwd, 'fixture.mjs')
  await writeFile(script, '#!/usr/bin/env node\n' + peer, { mode: 0o700 })
  const cli = process.platform === 'win32' ? join(cwd, 'fixture.cmd') : script
  if (process.platform === 'win32') await writeFile(cli, '@node "%~dp0fixture.mjs" %*\r\n')
  const notices: AcpSessionNotification[] = []
  const requests: RequestPermissionRequest[] = []
  let answer = 'no'
  const asked = Promise.withResolvers<void>()
  const agent = openKernelConnection(nativeSpec(kernel, cli, cwd, nativeDriver), {
    enableSessionCursors: true,
    bridgeChildren: { requestRoot: () => undefined },
    onSessionUpdate(params) {
      notices.push(params)
    },
    onPermissionRequest(params) {
      requests.push(params)
      if (answer === 'cancel') asked.resolve()
      return { outcome: { outcome: 'selected', optionId: answer === 'yes' ? 'yes' : 'no' } }
    },
  })
  t.after(async () => {
    await agent.close()
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
  })
  const init = await agent.initialize()
  assert.equal(init.agentInfo?.name, 'dsh-agent-bridge-' + kernel)
  const options = {
    cwd,
    mcpServers: [{ type: 'http' as const, name: 'fixture', url: 'http://127.0.0.1:1/lease', headers: [] }],
  }
  const session = await agent.newSession(options)
  const sessionId = session.sessionId
  const prompt = (text: string) => {
    answer = text === 'allow' ? 'yes' : text === 'cancel' ? 'cancel' : 'no'
    return agent.prompt(sessionId, [{ type: 'text', text }])
  }
  return { agent, sessionId, prompt, options, notices, requests, asked, session }
}

for (const kernel of ['claude', 'codex'] as const) {
  test(
    kernel + ' native protocol keeps tool approvals, child output and cursor on the correct session',
    { timeout: 15000 },
    async (t) => {
      const { agent, sessionId, prompt, options, notices, requests } = await launch(t, kernel)
      assert.equal((await prompt('allow')).stopReason, 'end_turn')
      assert.equal(requests.length, 1)
      assert.equal(requests[0]?.toolCall.toolCallId, 'tool')
      const chunks = notices.filter((n) => n.update.sessionUpdate === 'agent_message_chunk')
      assert.deepEqual(
        chunks.map((n) => n.sessionId === sessionId),
        [false, true],
      )
      assert.doesNotMatch(JSON.stringify(notices), /TEST_SECRET|wrong-session|127\.0\.0\.1/)
      const updates = notices.map((n) => n.update)
      assert.ok(updates.some((u) => u.sessionUpdate === 'subagent_update' && u.state?.state === 'idle'))
      assert.ok(
        updates.some(
          (u) =>
            u.sessionUpdate === 'tool_call_update' && u.toolCallId === 'tool' && u.status === 'completed',
        ),
      )
      assert.ok(updates.some((u) => u.sessionUpdate === 'usage_update' && u.used === 10 && u.size === 100))
      const point = updates.find((u) => u.sessionUpdate === 'cursor_update')
      assert.equal(point?.cursorId, kernel === 'claude' ? cursor : 'turn')
      const branch = await agent.forkSession(sessionId, {
        ...options,
        historyForkPoint: { kind: 'cursor', cursorId: point!.cursorId },
      })
      assert.notEqual(branch.sessionId, sessionId)
      await agent.closeSession(branch.sessionId)
      assert.equal((await prompt('deny')).stopReason, 'end_turn')
      assert.equal(requests.length, 2)
      assert.equal((await prompt('/compact')).stopReason, 'end_turn')
      assert.ok(
        notices.some(
          (n) => n.update.sessionUpdate === 'compaction_update' && n.update.status === 'completed',
        ),
      )
      await agent.closeSession(sessionId)
      await agent.resumeSession(sessionId, options)
      await agent.closeSession(sessionId)
      await assert.rejects(
        agent.resumeSession(kernel === 'claude' ? child : randomUUID(), options),
        (e) =>
          !JSON.stringify(e).includes('TEST_SECRET') &&
          (kernel === 'claude' || (e as any)?.cause?.data?.reason === 'model_provider_mismatch'),
      )
    },
  )
  test(kernel + ' a denied command has a rejection receipt, separate from process failure', async (t) => {
    const { prompt, notices } = await launch(t, kernel)
    await prompt('deny')
    const receipts = notices.flatMap(({ update }) =>
      update.sessionUpdate === 'tool_call_update' && update.toolCallId === 'tool'
        ? [update._meta?.['dsh/outcome']]
        : [],
    )
    assert.deepEqual(receipts, ['rejected'])
  })
  test(
    kernel + ' disconnect or missing turn receipt invalidates the writer without resending',
    { timeout: 15000 },
    async (t) => {
      const { agent, prompt, requests } = await launch(t, kernel)
      await assert.rejects(
        prompt('unknown'),
        (error) =>
          error instanceof Error &&
          Reflect.get(error, 'kind') === 'crash' &&
          !JSON.stringify(error).includes('TEST_SECRET'),
      )
      assert.equal(agent.isTransportAvailable, false)
      await assert.rejects(prompt('allow'))
      assert.equal(requests.length, 0)
    },
  )
  test(
    kernel + ' interrupt awaits the native terminal event and rejects concurrent dispatch',
    { timeout: 15000 },
    async (t) => {
      const { agent, prompt, sessionId, asked } = await launch(t, kernel)
      const pending = prompt('cancel')
      await asked.promise
      await assert.rejects(prompt('other'))
      await agent.cancel(sessionId)
      assert.equal((await pending).stopReason, 'cancelled')
      await agent.closeSession(sessionId)
    },
  )
}

test('an unknown Claude child never acquires the root permission prompt', { timeout: 15000 }, async (t) => {
  const { agent, prompt, sessionId, requests } = await launch(t, 'claude')
  assert.equal((await prompt('unknown-child')).stopReason, 'end_turn')
  assert.equal(requests.length, 0)
  await agent.closeSession(sessionId)
})

test('Claude effort changes preserve the workflow and require CLI confirmation', async (t) => {
  const { agent, sessionId } = await launch(t, 'claude')
  const result = await agent.setConfigOption(sessionId, 'reasoning_effort', 'high')
  assert.equal(result.configOptions.find((option) => option.id === 'reasoning_effort')?.currentValue, 'high')
  await assert.rejects(agent.setConfigOption(sessionId, 'reasoning_effort', 'low'))
})

test('Codex explicit tool items preserve failure and missing outcomes, unrelated items stay out', async (t) => {
  const { prompt, notices } = await launch(t, 'codex')
  await prompt('novel-tools')
  const results = notices.flatMap(({ update }) =>
    update.sessionUpdate === 'tool_call_update'
      ? [[update.toolCallId, update._meta?.['dsh/outcome'] ?? update.status]]
      : [],
  )
  assert.deepEqual(results, [
    ['dynamic', 'failed'],
    ['novel', 'unknown'],
    ['shell-no-status', 'unknown'],
  ])
})

test('Codex retries a transient catalog error and retrieves later pages without hidden models', async (t) => {
  const { session } = await launch(t, 'codex')
  const config = session.configOptions?.find((option) => option.category === 'model')
  assert(config?.type === 'select')
  assert.deepEqual(
    config.options.map((item) => ('value' in item ? item.value : null)),
    ['m', 'extra'],
  )
})

test('a partial Codex inventory marks the current model unverified', async (t) => {
  const { session } = await launch(t, 'codex', fixture.replace('if (!listed++)', 'if (true)'))
  const config = session.configOptions?.find((option) => option.category === 'model')
  assert(config?.type === 'select')
  assert.equal(config.currentValue, 'm')
  assert.equal(config.description, 'Incomplete model list')
})

test('Codex nested turn receipts keep the declaring parent and track the 65th child', async (t) => {
  const peer = fixture.replace(
    "if (input==='novel-tools')",
    `
  const spawn = (parent, id, status='running') => event('item/completed',{
    threadId:parent, item:{id:'spawn-'+id,type:'collabAgentToolCall',tool:'spawnAgent',senderThreadId:parent,
      receiverThreadIds:[id],agentsStates:{[id]:{status}}}})
  spawn(id,child)
  event('turn/started',{threadId:child,turn:{id:'turn'}})
  spawn(child,cursor)
  event('turn/started',{threadId:cursor,turn:{id:'grandchild'}})
  event('turn/completed',{threadId:cursor,turn:{id:'grandchild',status:'completed'}})
  for(let i=1;i<=64;i++) spawn(id, 'b9c4fbc8-26fc-48ec-8428-'+String(i).padStart(12,'0'),'completed')
  end('completed')
  continue
  if (input==='novel-tools')`,
  )
  const { prompt, notices } = await launch(t, 'codex', peer)
  await prompt('nested')
  const updates = notices.flatMap(({ sessionId, update }) =>
    update.sessionUpdate === 'subagent_update'
      ? [{ parent: sessionId, id: update.sessionId, state: update.state?.state }]
      : [],
  )
  assert.deepEqual(
    updates.filter((row) => row.id === cursor && row.state === 'idle'),
    [{ parent: child, id: cursor, state: 'idle' }],
  )
  assert.equal(new Set(updates.map((row) => row.id)).size, 66)
})
