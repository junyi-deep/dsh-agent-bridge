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
let effort = 'medium', mode = 'default', listed = 0
let approvalPolicy='on-request',sandbox={type:'readOnly',networkAccess:false}
let input
const questions = [{id:'q',question:'Colors?',options:[{label:'Red',description:'warm'},{label:'Blue',description:'cool'}],multiSelect:!codex}]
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
      result({approvalPolicy,sandbox,thread:{id:fork?child:id,turns:fork?[{id:p.lastTurnId}]:[]},model:'m'})
    } else if (m.method === 'thread/settings/update') {
      assert.equal(p.threadId,id)
      if(p.approvalPolicy!=='never') approvalPolicy=p.approvalPolicy??approvalPolicy
      sandbox=p.sandboxPolicy??sandbox
      result({})
      event('thread/settings/updated',{threadSettings:{approvalPolicy,sandboxPolicy:sandbox}})
    } else if (m.method === 'model/list') {
      if (!listed++) { emit({id:m.id,error:{code:-32603,message:'temporary inventory failure'}}); continue }
      if (p.cursor === 'more') { result({data:[{model:'extra'},{model:'ignored', hidden:true}]}); continue }
      result({nextCursor:'more',data:[{model:'m',defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]})
    } else if (m.method === 'turn/start') {
      input = p.input[0].text
      if(input==='workspace'){
        assert.equal(approvalPolicy,'untrusted')
        assert.deepEqual(sandbox,{type:'workspaceWrite',writableRoots:[],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true})
      }
      if(input==='unknown') {
        emit({id:m.id,error:{code:-32603,message:'TEST_SECRET'}})
        continue
      }
      result({turn:{id:'turn'}})
      event('turn/started',{turn:{id:'turn'}})
      if(input==='form'){
        emit({id:'form',method:'item/tool/requestUserInput',params:{threadId:id,turnId:'turn',itemId:'form',questions}})
        continue
      }
      if(input==='withdraw') {
        emit({id:'withdrawn',method:'item/permissions/requestApproval',params:{threadId:id,turnId:'turn',itemId:'files',cwd:process.cwd(),permissions:{network:{enabled:true},fileSystem:null}}})
        setTimeout(()=>event('serverRequest/resolved',{requestId:'withdrawn'}),50)
        setTimeout(()=>end('completed'),180)
        continue
      }
      if(input==='grant-command'||input==='malformed-command'){
        event('item/started',{item:tool})
        emit({id:'command-request',method:'item/commandExecution/requestApproval',params:{
          threadId:id,turnId:'turn',itemId:'tool',command:'fixture',availableDecisions:input==='malformed-command'?'acceptForSession':['accept','acceptForSession','decline']
        }})
        continue
      }
      if(input.startsWith('grant-')) {
        emit({id:'grant',method:'item/permissions/requestApproval',params:{threadId:id,turnId:'turn',itemId:'files',cwd:process.cwd(),reason:'read notes',permissions:{network:null,fileSystem:{read:['/notes'],write:null},...(input==='grant-unknown'?{unsupported:true}:{})}}})
        continue
      }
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
    } else if(m.id==='form'){
      assert.deepEqual(m.result.answers,{q:{answers:['Red']}})
      end('completed')
    } else if (m.id === 'withdrawn') {
      throw Error('No answer is accepted for a withdrawn request')
    } else if(m.id==='command-request'){
      assert.equal(m.result.decision,input==='malformed-command'?'decline':'acceptForSession')
      end('completed')
    } else if (m.id === 'grant') {
      const declined = input==='grant-unknown'||input==='grant-no'
      assert.deepEqual(m.result.permissions,declined ? {} : {fileSystem:{read:['/notes'],write:null}})
      assert.equal(m.result.scope,input==='grant-session'?'session':'turn')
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
      if(request.subtype==='set_permission_mode' && request.mode!=='auto') mode=request.mode
      if(request.subtype==='apply_flag_settings'){
        assert.equal(request.settings.ultracode,true)
        if(request.settings.effortLevel!=='low') effort=request.settings.effortLevel
      }
      emit({type:'control_response',response:{subtype:'success',request_id:m.request_id,
        response:{mode,current_permission_mode:mode,applied:{effort,ultracodeRequested:true},models:[{value:'m',supportsEffort:true,supportedEffortLevels:['medium','high','low']}],commands:[{name:'compact'}],secret:'TEST_SECRET'}}})
      if(request.subtype==='interrupt') claude({type:'result',subtype:'error_during_execution',is_error:true})
    } else if (m.type === 'user') {
      input = m.message.content[0].text
      if(input.startsWith('expect-')) assert.equal(mode,input.slice(7))
      if(input==='unknown') process.exit(17)
      if(input==='/compact') {
        claude({type:'system',subtype:'status',status:'compacting'})
        claude({type:'system',subtype:'compact_boundary'})
        claude({type:'result',subtype:'success'}); continue
      }
      if(input==='form'){
        emit({type:'control_request',request_id:'form',request:{subtype:'can_use_tool',tool_use_id:'form',tool_name:'AskUserQuestion',input:{questions}}})
        continue
      }
      if(input==='exit-plan') {
        emit({type:'control_request', request_id:'plan',request:{subtype:'can_use_tool',
          tool_use_id:'plan-id',tool_name:'ExitPlanMode',input:{plan:'First line\nLast line'}}})
        continue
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
      if(input==='form'){
        assert.deepEqual(m.response.response.updatedInput.answers,{'Colors?':'Red, Blue'})
        claude({type:'result',subtype:'success'})
        continue
      }
      if(input==='exit-plan') {
        assert.equal(m.response.response.behavior,'allow')
        assert.deepEqual(m.response.response.updatedPermissions,[{type:'setMode',mode:'acceptEdits',destination:'session'}])
        claude({type:'result',subtype:'success'})
        continue
      }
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
  const reasons: unknown[] = []
  const forms: unknown[] = []
  let answer = 'no'
  const asked = Promise.withResolvers<void>()
  const agent = openKernelConnection(nativeSpec(kernel, cli, cwd, nativeDriver), {
    enableSessionCursors: true,
    bridgeChildren: { requestRoot: () => undefined },
    onSessionUpdate(params) {
      notices.push(params)
    },
    async onElicitationRequest(params) {
      forms.push('requestedSchema' in params && params.requestedSchema)
      return { action: 'accept', content: { q0: kernel === 'claude' ? ['Red', 'Blue'] : 'Red' } }
    },
    async onPermissionRequest(params, signal) {
      if (answer === 'grant-session' && signal) {
        signal.addEventListener('abort', () => reasons.push(signal.reason), { once: true })
        await new Promise((resolve) => setTimeout(resolve, 35))
      }
      if (answer === 'withdraw' && signal) {
        await new Promise<void>((resolve) =>
          signal.addEventListener(
            'abort',
            () => {
              reasons.push(signal.reason)
              resolve()
            },
            { once: true },
          ),
        )
      }
      requests.push(params)
      if (answer === 'cancel') asked.resolve()
      const optionId = answer.startsWith('grant-') ? answer.slice(6) : answer === 'yes' ? 'yes' : 'no'
      return { outcome: { outcome: 'selected', optionId } }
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
    answer = text === 'allow' || text === 'exit-plan' ? 'yes' : text
    if (text === 'grant-command') answer = 'grant-session'
    return agent.prompt(sessionId, [{ type: 'text', text }])
  }
  return { agent, sessionId, prompt, options, notices, requests, asked, reasons, forms, session }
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

test('Claude mode must be acknowledged before the first message and follow restores the kernel default', async (t) => {
  const { agent, sessionId, prompt } = await launch(t, 'claude')
  assert.equal(agent.nativePermissions?.(sessionId).actual.mode, 'default')
  const apply = (mode?: string) => agent.applyNativePermissions!(sessionId, mode ? { mode } : {})
  assert.equal((await apply('plan')).actual.mode, 'plan')
  await prompt('expect-plan')
  await assert.rejects(apply('auto'))
  assert.equal(agent.nativePermissions?.(sessionId).actual.mode, 'plan')
  assert.equal((await apply()).actual.mode, 'default')
  await prompt('expect-default')
})

test('Codex verifies independent approval and file access choices using the thread receipt before turn/start', async (t) => {
  const { agent, sessionId, prompt } = await launch(t, 'codex')
  assert.deepEqual(agent.nativePermissions?.(sessionId).actual, {
    approval: 'on-request',
    sandbox: 'readOnly',
  })
  const apply = (approval?: string, sandbox?: string) =>
    agent.applyNativePermissions!(sessionId, { approval, sandbox })
  assert.deepEqual((await apply('untrusted', 'workspaceWrite')).actual, {
    approval: 'untrusted',
    sandbox: 'workspaceWrite',
  })
  await prompt('workspace')
  await assert.rejects(apply('never', 'readOnly'))
  assert.deepEqual(agent.nativePermissions?.(sessionId).actual, {
    approval: 'untrusted',
    sandbox: 'readOnly',
  })
  assert.deepEqual((await apply()).actual, { approval: 'on-request', sandbox: 'readOnly' })
})

test('a rejected or superseded restriction blocks dispatch, unknown identity cannot reuse high permission', async (t) => {
  const { KernelPermissions } = await import('../src/host/kernel-permissions.ts')
  const rows = new Map()
  const permissions = new KernelPermissions({
    get: (key) => rows.get(key),
    put: async (key, value) => {
      rows.set(key, value)
    },
  })
  const scope = {
    sid: 's',
    provider: 'acp-claude',
    kernel: 'claude',
    account: 'a',
    workspace: 'work',
    environment: 'local',
    cwd: '/work',
  } as const
  const { agent, sessionId, prompt } = await launch(t, 'claude')
  const prepare = () =>
    permissions.prepare(scope, {
      read: () => agent.nativePermissions!(sessionId),
      apply: (choice) => agent.applyNativePermissions!(sessionId, choice),
    })
  const save = (mode: 'plan' | 'auto' | 'bypassPermissions') =>
    permissions.set(scope, {
      choice: { mode },
      scope: 'session',
      revision: permissions.read(scope).revision,
      confirm: true,
    })
  await save('plan')
  const verify = await prepare()
  assert.equal(verify(), true)
  await prompt('expect-plan')
  await save('auto')
  assert.equal(verify(), false)
  await assert.rejects(prepare())
  assert.equal(permissions.read(scope).state, 'rejected')
  assert.deepEqual(permissions.read(scope).actual, { mode: 'plan' })
  await save('bypassPermissions')
  assert.equal((await prepare())(), true)
  await assert.rejects(prepare())
  assert.equal(permissions.read(scope).state, 'confirm')
})

test('Codex only grants requested resources for the chosen turn or session, declines unsupported scopes', async (t) => {
  const { prompt, requests, notices } = await launch(t, 'codex')
  for (const level of ['turn', 'session', 'no', 'unknown'])
    assert.equal((await prompt('grant-' + level)).stopReason, 'end_turn')
  assert.equal(requests.length, 3)
  assert.match(JSON.stringify(notices), /permissionIssue.*unsupported/)
  assert.match(JSON.stringify(requests[0]?.toolCall.rawInput), /read notes.*\/notes/)
  assert.deepEqual(
    requests[0]?.options.map((o) => o.optionId),
    ['turn', 'session', 'no'],
  )
})

test('Claude plan approval shows the entire plan, offers revision and restores the last non-elevated mode', async (t) => {
  const { agent, sessionId, prompt, requests } = await launch(t, 'claude')
  await agent.applyNativePermissions!(sessionId, { mode: 'acceptEdits' })
  await agent.applyNativePermissions!(sessionId, { mode: 'plan' })
  await prompt('exit-plan')
  assert.deepEqual(requests[0]?.toolCall.rawInput, {
    plan: 'First line\nLast line',
    afterApproval: 'acceptEdits',
  })
  assert.deepEqual(
    requests[0]?.options.map((o) => o.optionId),
    ['yes', 'revise', 'no'],
  )
})

test('Codex withdraws the exact pending permission before ending the turn and receives no stale reply', async (t) => {
  const { prompt, reasons } = await launch(t, 'codex')
  assert.equal((await prompt('withdraw')).stopReason, 'end_turn')
  assert.deepEqual(reasons, ['withdrawn'])
})

for (const kernel of ['claude', 'codex'] as const)
  test(kernel + ' passes through titled native choices and returns typed answers', async (t) => {
    const { prompt, forms, requests } = await launch(t, kernel)
    assert.equal((await prompt('form')).stopReason, 'end_turn')
    const choices = [
      { const: 'Red', title: 'Red', description: 'warm' },
      { const: 'Blue', title: 'Blue', description: 'cool' },
    ]
    const field =
      kernel === 'codex'
        ? { type: 'string', oneOf: choices }
        : { type: 'array', items: { type: 'string', anyOf: choices }, minItems: 1 }
    assert.deepEqual(forms, [
      {
        type: 'object',
        required: kernel === 'claude' ? [] : ['q0'],
        properties: {
          q0: { title: 'Colors?', ...field },
          ...(kernel === 'claude' && { q0_custom: { type: 'string' } }),
        },
      },
    ])
    assert.equal(requests.length, 0)
  })
test('a late Codex receipt is delivered once to the old observer without touching a reused item', async (t) => {
  const peer = fixture.replace("      input = p.input[0].text", `
      input = p.input[0].text
      result({turn:{id:input}})
      event('turn/started',{turn:{id:input}})
      event('item/started',{turnId:input,item:tool})
      if(input==='next'){
        for(const turnId of ['foreign','first','first','next'])
          event('item/completed',{turnId,item:{...tool,status:turnId==='next'?'failed':'completed'}})
      }
      event('turn/completed',{turn:{id:input,status:'completed'}})
      continue`)
  const { agent, sessionId, prompt, notices } = await launch(t, 'codex', peer)
  await prompt('first')
  const updates: AcpSessionNotification[] = []
  await agent.prompt(sessionId, [{ type: 'text', text: 'next' }], (n) => { updates.push(n) })
  const outcomes = (events: AcpSessionNotification[]) =>
    events.flatMap(({ update }) => update.sessionUpdate === 'tool_call_update' ? [update.status] : [])
  assert.deepEqual(outcomes(notices), ['completed', 'failed'])
  assert.deepEqual(outcomes(updates), ['failed'])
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

test('Codex command offers the exact native per-session decision only when advertised', async (t) => {
  const { prompt, requests } = await launch(t, 'codex')
  await prompt('allow')
  assert.deepEqual(
    requests.at(-1)?.options.map((o) => o.optionId),
    ['yes', 'no'],
  )
  await prompt('malformed-command')
  assert.equal(requests.length, 1)
  await prompt('grant-command')
  assert.deepEqual(
    requests.at(-1)?.options.map((o) => o.optionId),
    ['yes', 'session', 'no'],
  )
})

test('Codex distinguishes same-name skill sources without revealing installation paths', async (t) => {
  const peer = fixture.replace("if (m.method === 'turn/start')", `
    if (m.method === 'skills/list') result({data:[{skills:['repo','user'].map(scope => ({
      name:'qa',scope,path:'/private/TEST_SECRET/'+scope+'/qa/SKILL.md',description:scope+' checks'
    }))}]})
    else if (m.method === 'turn/start')`)
  const { notices, prompt } = await launch(t, 'codex', peer)
  await prompt('allow')
  const skills = notices.flatMap(({ update }) =>
    update.sessionUpdate === 'available_commands_update'
      ? update.availableCommands.filter((c) => c.name === '$qa') : [])
  assert.deepEqual(skills.map((s) => s._meta?.['dsh/skillSource']), ['repo', 'user'])
  assert.doesNotMatch(JSON.stringify(notices), /TEST_SECRET/)
})

test('Codex inventories report loading, missing and partial results independently', async (t) => {
  const { notices, prompt } = await launch(
    t,
    'codex',
    fixture.replace(
      "if (m.method === 'turn/start')",
      `if (m.method === 'skills/list') result({data:[{skills:[{name:'qa'}],errors:[{path:'TEST_SECRET'}]}]})
     else if (m.method === 'mcpServerStatus/list') result({data:[{name:'docs',runtimeStatus:'ready',tools:{lookup:{}}}]})
     else if (m.method === 'hooks/list') result({data:[{hooks:[]}]})
     else if (m.method === 'turn/start')`,
    ),
  )
  await prompt('allow')
  const snapshots = notices.map((n) => n.update._meta?.['dsh/resources']).filter(Boolean) as any[]
  assert.ok(snapshots.some((s) => s.status?.skills === 'loading'))
  assert.ok(snapshots.some((s) => s.status?.skills === 'partial' && s.skills[0] === 'qa'))
  assert.ok(snapshots.some((s) => s.status?.agents === 'unavailable'))
  assert.ok(snapshots.some((s) => s.hooks?.length === 0))
  assert.ok(snapshots.some((s) => s.mcp?.[0].tools[0] === 'lookup'))
  assert.doesNotMatch(JSON.stringify(snapshots), /TEST_SECRET/)
})

test('a successful turn without a matching compact item is not a compaction receipt', async (t) => {
  const { prompt, notices } = await launch(
    t,
    'codex',
    fixture.replace(
      "event('item/completed',{item:{type:'contextCompaction',id:'compact'}})",
      "event('item/started',{item:{type:'contextCompaction',id:'a'}}); event('item/completed',{item:{type:'contextCompaction',id:'b'}})",
    ),
  )
  await prompt('/compact')
  assert.deepEqual(
    notices.flatMap((n) => (n.update.sessionUpdate === 'compaction_update' ? [n.update.status] : [])),
    ['in_progress'],
  )
})

test('a disposable probe checks each model before advertising its own effort levels', async (t) => {
  const { AcpClientConnection } = await import(
    new URL('../lib/acp/lib/protocol/v1/connection.js', import.meta.url).href
  )
  const peer = fixture.replace(
    "models:[{value:'m'",
    "models:[{value:'default',supportsEffort:true,supportedEffortLevels:['medium','auto','off']},{value:'m'",
  )
  const {
    options: { cwd },
  } = await launch(t, 'claude', peer)
  const cli = join(cwd, process.platform === 'win32' ? 'fixture.cmd' : 'fixture.mjs')
  const result = await AcpClientConnection.probe(nativeSpec('claude', cli, cwd, nativeDriver), { cwd })
  assert.deepEqual(
    result.modelConfigOptions?.default?.[0].options.map((o: any) => o.value),
    ['medium', 'auto', 'off'],
  )
  assert.deepEqual(
    result.modelConfigOptions?.m?.[0].options.map((o: any) => o.value),
    ['medium', 'high', 'low'],
  )
})

test('Codex separates a thread total from the last context and excludes pre-resume consumption', async (t) => {
  const { prompt, agent, sessionId, options, notices } = await launch(
    t,
    'codex',
    fixture
      .replace('let input', 'let input,count=0')
      .replace('last:{totalTokens:10}', 'last:{totalTokens:10},total:{totalTokens:++count*25}'),
  )
  const read = () =>
    notices.flatMap((n) => {
      const costs = (n.update._meta?.['dsh/resources'] as any)?.consumption
      return costs ? [costs] : []
    })
  await prompt('allow')
  await prompt('allow')
  assert.deepEqual(read(), [
    { thread: 25, turn: 25 },
    { thread: 50, turn: 25 },
  ])
  await agent.closeSession(sessionId)
  await agent.resumeSession(sessionId, options)
  await prompt('allow')
  assert.deepEqual(read().at(-1), { thread: 25 })
})

test('Claude counts only disjoint complete parent messages, excluding repeated blocks and child usage', async (t) => {
  const { prompt, notices } = await launch(
    t,
    'claude',
    fixture
      .replace("id:'child-msg',", "id:'child-msg',usage:{input_tokens:100,output_tokens:200},")
      .replace(
        "claude({type:'stream_event',event:{type:'message_start'",
        `for(let i=0;i<2;i++) claude({type:'assistant',message:{id:'first',content:[],usage:{input_tokens:9,output_tokens:1,cache_read_input_tokens:4,cache_creation_input_tokens:1}}})
      claude({type:'stream_event',event:{type:'message_start'`,
      )
      .replace(
        'usage:{input_tokens:9,output_tokens:1}}})',
        'usage:{input_tokens:9,output_tokens:1,cache_read_input_tokens:0,cache_creation_input_tokens:0}}})',
      ),
  )
  await prompt('allow')
  assert.ok(notices.some((n) => (n.update._meta?.['dsh/resources'] as any)?.consumption?.turn === 25))
})

test('Codex rechecks one startup account notification only for a stable recipient', async (t) => {
  const peer = (mode: string) =>
    fixture.replace(
      "if (m.method === 'model/list')",
      `if (m.method === 'account/read') {
        const mode = ${JSON.stringify(mode)}
        const first = !globalThis.readAccount
        globalThis.readAccount = true
        if (first || mode === 'repeat') event('account/updated', {})
        result(mode === 'unknown' ? {} : {
          userId: 'test', workspaceRouting: {
            chatgptAccountId: !first && mode === 'changed' ? 'other' : 'org',
            backendOrigin: 'https://chatgpt.com'
          }
        })
      } else if (m.method === 'model/list')`,
    )
  const { agent, sessionId, prompt } = await launch(t, 'codex', peer('stable'))
  assert.ok(agent.nativePermissions!(sessionId).identity)
  assert.equal((await prompt('allow')).stopReason, 'end_turn')
  for (const mode of ['changed', 'unknown', 'repeat']) await assert.rejects(launch(t, 'codex', peer(mode)))
})

test('an account update expires the open card and rejects new grants on the old Codex turn', async (t) => {
  const peer = fixture
    .replace("        continue\n      }\n      if(input.startsWith('grant-'))", `
        event('account/updated',{})
        emit({id:'after',method:'item/commandExecution/requestApproval',params:{
          threadId:id,turnId:'turn',itemId:'tool',command:'fixture'
        }})
        continue
      }
      if(input.startsWith('grant-'))`)
    .replace("} else if(m.id==='command-request'){", `
    } else if(m.id==='after'){
      assert.equal(m.result.decision, 'decline')
    } else if(m.id==='command-request'){`)
    .replace("input==='malformed-command'?'decline':'acceptForSession'", "'decline'")
  const { prompt, requests, reasons } = await launch(t, 'codex', peer)
  assert.equal((await prompt('grant-command')).stopReason, 'end_turn')
  assert.equal(requests.length, 1)
  assert.deepEqual(reasons, ['expired'])
})

test('native quota appears only for a verified identity and is invalidated on account change', async (t) => {
  const peer = fixture
    .replace(
      "if (m.method === 'model/list')",
      `if(m.method==='account/read') result({userId:'test',workspaceRouting:{chatgptAccountId:'org',backendOrigin:'https://chatgpt.com'}})
    else if (m.method === 'model/list')`,
    )
    .replace(
      "if(input==='form'){",
      `
      event('account/rateLimits/updated',{rateLimits:{limitId:'codex',primary:{usedPercent:85,resetsAt:4102444800,windowDurationMins:300}}})
      if(input==='deny') event('account/updated',{})
      if(input==='form'){`,
    )
  const under = (provider: string) =>
    launch(
      t,
      'codex',
      peer.replace(
        'result({approvalPolicy,sandbox,thread:',
        'result({modelProvider:' + JSON.stringify(provider) + ',approvalPolicy,sandbox,thread:',
      ),
    )
  const unmatched = await under('other')
  await unmatched.prompt('allow')
  assert.equal(unmatched.agent.nativePermissions!(unmatched.sessionId).quota, undefined)
  const { agent, sessionId, prompt } = await under('openai')
  await prompt('allow')
  const read = () => agent.nativePermissions!(sessionId).quota
  assert.deepEqual(read()?.windows, [{ remaining: 15, minutes: 300, reset: 4102444800000 }])
  await prompt('deny')
  assert.equal(read(), undefined)
  await assert.rejects(agent.applyNativePermissions!(sessionId, { sandbox: 'dangerFullAccess' }))
})

test('structured Codex limit rejections differ from connection loss without echo or resend', async (t) => {
  for (const [code, reason] of [
    ['rateLimitExceeded', 'rate'],
    ['usageLimitExceeded', 'quota'],
    ['unauthorized', 'auth'],
  ]) {
    const { prompt, requests } = await launch(
      t,
      'codex',
      fixture.replace(
        "if(input==='form'){",
        `
      event('turn/completed',{turn:{id:'turn',status:'failed',error:{codexErrorInfo:'${code}',message:'TEST_SECRET'}}})
      continue
      if(input==='form'){`,
      ),
    )
    await assert.rejects(
      prompt('allow'),
      (e: any) => e.cause?.data?.reason === reason && !JSON.stringify(e).includes('TEST_SECRET'),
    )
    assert.equal(requests.length, 0)
  }
})

test('Claude reports the last verified setting after rejecting an effort without presenting the rejected value as applied', async (t) => {
  const { agent, sessionId, notices } = await launch(t, 'claude')
  await agent.setConfigOption(sessionId, 'reasoning_effort', 'high')
  await assert.rejects(agent.setConfigOption(sessionId, 'reasoning_effort', 'low'))
  const evidence = notices.flatMap((n) => {
    const value = (n.update._meta?.['dsh/resources'] as any)?.effort
    return value ? [value] : []
  })
  assert.deepEqual(evidence.at(-1), { model: 'm', requested: 'low', confirmed: 'high' })
})

test('an explicitly advertised Codex effort needs no invented default to reach turn/start', async (t) => {
  const { session, sessionId, agent, prompt } = await launch(
    t,
    'codex',
    fixture
      .replace(
        "defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high'}]",
        "supportedReasoningEfforts:[{reasoningEffort:'ultra'},{reasoningEffort:'off'}]",
      )
      .replace('input = p.input[0].text', "assert.equal(p.effort,'ultra'); input = p.input[0].text"),
  )
  const control = session.configOptions?.find((o) => o.id === 'reasoning_effort')
  assert.ok(control && control.type === 'select')
  assert.deepEqual(
    control.options.map((o) => 'value' in o && o.value),
    ['ultra', 'off'],
  )
  assert.ok(!control.options.some((o) => 'value' in o && o.value === control.currentValue))
  await agent.setConfigOption(sessionId, 'reasoning_effort', 'ultra')
  await prompt('allow')
})

test('only an isolated Claude model call supplies disjoint request statistics to DSH', async (t) => {
  const { prompt, notices } = await launch(
    t,
    'claude',
    fixture.replace(
      "if(input==='/compact')",
      `
      if(input==='single' || input==='multiple'){
        const usage={input_tokens:12,output_tokens:4,cache_creation_input_tokens:5,cache_read_input_tokens:8}
        claude({type:'assistant',message:{id:input,content:[{type:'text',text:'ok'}],usage}})
        claude({type:'result',num_turns:input==='single'?1:2,subtype:'success',total_cost_usd:0.002,usage,modelUsage:{m:{contextWindow:100}}})
        continue
      }
      if(input==='/compact')`,
    ),
  )
  const result = await prompt('single')
  assert.deepEqual(result._meta?.['dsh/usage'], {
    inputTokens: 12,
    outputTokens: 4,
    cacheReadTokens: 8,
    cacheWriteTokens: 5,
    totalTokens: 29,
  })
  assert.equal((await prompt('multiple'))._meta?.['dsh/usage'], undefined)
  assert.ok(
    notices.some((n) => (n.update._meta?.['dsh/resources'] as any)?.consumption?.reportedUsd === 0.002),
  )
})

test('a Claude billing rejection does not claim that usage was exhausted', async (t) => {
  const { prompt } = await launch(
    t,
    'claude',
    fixture.replace(
      "if(input==='/compact')",
      `
      if(input==='bill'){
        claude({type:'assistant',error:'billing_error',message:{id:input,content:[]}})
        claude({type:'result',is_error:true,subtype:'error_during_execution'})
        continue
      }
      if(input==='/compact')`,
    ),
  )
  await assert.rejects(prompt('bill'), (e: any) => e.cause?.data?.reason === 'billing')
})

test('a second RPC for an answered Codex item cannot collect the answer twice', async (t) => {
  const peer = fixture.replace(
    "assert.deepEqual(m.result.answers,{q:{answers:['Red']}})",
    `assert.deepEqual(m.result.answers,{q:{answers:['Red']}})
      emit({id:'again',method:'item/tool/requestUserInput',params:{threadId:id,turnId:'turn',itemId:'form',questions}})
      continue
    } else if(m.id==='again'){
      assert.deepEqual(m.result.answers,{})`,
  )
  const { prompt, forms } = await launch(t, 'codex', peer)
  assert.equal((await prompt('form')).stopReason, 'end_turn')
  assert.equal(forms.length, 1)
})

test('a successful Claude terminal result wins the race with a local stop request', async (t) => {
  const { agent, sessionId, prompt, asked } = await launch(
    t,
    'claude',
    fixture.replace(
      "if(request.subtype==='interrupt') claude({type:'result',subtype:'error_during_execution',is_error:true})",
      "if(request.subtype==='interrupt') claude({type:'result',subtype:'success',result:'already done'})",
    ),
  )
  const pending = prompt('cancel')
  await asked.promise
  await agent.cancel(sessionId)
  assert.equal((await pending).stopReason, 'end_turn')
})

test('live Codex steering carries the expected turn and waits for its receipt without interrupting', async (t) => {
  const { agent, sessionId, prompt, notices } = await launch(
    t,
    'codex',
    fixture
      .replace(
        "if (input === 'cancel') continue",
        "if (input === 'cancel') {event('item/agentMessage/delta',{itemId:'ready',delta:'ready'}); continue}",
      )
      .replace(
        "if (m.method === 'turn/interrupt') {",
        `if (m.method === 'turn/steer') {
      assert.equal(p.expectedTurnId,'turn')
      assert.equal(p.threadId,id)
      assert.equal(p.input[0].text,'clarify')
      result({turnId:'turn'})
      end('completed')
    } else if (m.method === 'turn/interrupt') {`,
      ),
  )
  const steer = () => agent.steer(sessionId, [{ type: 'text', text: 'clarify' }])
  assert.equal(await steer(), 'promptRequired')
  const pending = prompt('cancel')
  await import('node:timers/promises').then(async ({ setTimeout }) => {
    for (
      let i = 0;
      i < 100 && !notices.some(({ update }) => update.sessionUpdate === 'agent_message_chunk');
      i++
    )
      await setTimeout(10)
  })
  assert.equal(await steer(), 'injected')
  assert.equal((await pending).stopReason, 'end_turn')
  assert.equal(await steer(), 'promptRequired')
})

test('a text-only Codex model refuses images before dispatch and keeps the same thread usable', async (t) => {
  const { agent, sessionId, prompt } = await launch(
    t,
    'codex',
    fixture.replace(
      "model:'m',defaultReasoningEffort:",
      "model:'m',inputModalities:['text'],defaultReasoningEffort:",
    ),
  )
  let sent = false
  await assert.rejects(
    agent.prompt(
      sessionId,
      [
        { type: 'text', text: 'allow' },
        { type: 'image', mimeType: 'image/png', data: 'QQ==' },
      ],
      undefined,
      {
        beforeDispatch: () => {
          sent = true
        },
      },
    ),
    /图片|image/,
  )
  assert.equal(sent, false)
  assert.equal((await prompt('allow')).stopReason, 'end_turn')
})
