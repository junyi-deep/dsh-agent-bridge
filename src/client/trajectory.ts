import type { Context } from '@deepseek-ai/cordis'
import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  AssistantMessageNode,
  ConversationNodeDefinition,
  ToolCallBlock,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { toolRecord, toolTrace, type ToolTrace } from '../shared/tool-trace.ts'

function read(event: SessionEventLike) {
  if (String(event.type) !== toolRecord || !('ignorable' in event) || !event.ignorable) return
  return toolTrace.safeParse(event.data).data
}

const states = {
  pending: ['等待中', 'Pending'],
  in_progress: ['运行中', 'Running'],
  completed: ['成功', 'Succeeded'],
  failed: ['失败', 'Failed'],
  rejected: ['已拒绝', 'Rejected'],
  cancelled: ['已取消', 'Cancelled'],
  unknown: ['结果未知', 'Result unknown'],
}

const actors = {
  'native-question': ['人工确认', 'Human confirmation'],
  'native-approval': ['DSH 审批', 'DSH approval'],
  'external-policy': ['外部规则', 'External policy'],
  'unattended-delegation': ['无人值守', 'Unattended'],
  unknown: ['决策者未知', 'Unknown approver'],
}

const kinds = {
  execute: ['执行命令', 'Run command'],
  read: ['读取', 'Read'],
  edit: ['编辑', 'Edit'],
  move: ['移动', 'Move'],
  delete: ['删除', 'Delete'],
  search: ['搜索', 'Search'],
  fetch: ['获取', 'Fetch'],
  think: ['思考工具', 'Thinking tool'],
  switch_mode: ['切换模式', 'Switch mode'],
  other: ['未命名工具', 'Unnamed tool'],
}

function approvalSummary(row: ToolTrace, zh: boolean) {
  const approval = row.approval
  if (!approval) return ''
  const decisions = {
    waiting: ['等待审批', 'Awaiting approval'],
    allow_once: ['允许一次', 'Allow once'],
    reject_once: ['拒绝一次', 'Reject once'],
    allow_always: ['始终允许', 'Always allow'],
    reject_always: ['始终拒绝', 'Always reject'],
    allow_turn: ['本轮允许', 'Allowed for this turn'],
    allow_session: ['本会话允许', 'Allowed for this session'],
    withdrawn: ['内核已撤回', 'Withdrawn by kernel'],
    expired: ['审批已过期', 'Approval expired'],
    replaced: ['申请已替换', 'Request replaced'],
    cancelled: ['审批已取消', 'Approval cancelled'],
    unknown: ['审批结果未知', 'Approval unknown'],
  }
  const decision = decisions[approval.decision][zh ? 0 : 1]
  if (approval.decision === 'waiting') return decision
  const { via, waitMs } = approval
  const actor =
    via in actors
      ? actors[via as keyof typeof actors][zh ? 0 : 1]
      : (zh ? 'AI 辅助审批' : 'AI review') + ' (' + via.slice(0, -3) + ')'
  return [
    actor,
    decision,
    (zh ? '等待审批 ' : 'Approval wait ') + (waitMs === undefined ? '—' : waitMs + ' ms'),
  ].join(' · ')
}

function head(row: ToolTrace, zh: boolean) {
  const label = row.name || kinds[row.kind][zh ? 0 : 1]
  const source =
    row.origin === 'dsh'
      ? 'DSH'
      : row.origin === 'mcp'
        ? zh
          ? '来源待核实'
          : 'Unverified source'
        : zh
          ? '内核'
          : 'Kernel'
  const approval = approvalSummary(row, zh)
  const status =
    row.approval?.decision === 'waiting' ? approval : states[row.hostResult ?? row.state][zh ? 0 : 1]
  const task = row.taskId && (zh ? '子任务 ' : 'Child task ') + row.taskId.slice(0, 8)
  const parent = row.parentTaskId?.slice(0, 8)
  return {
    callId: 'bridge:' + row.callId,
    name: [task, source, label, status].filter(Boolean).join(' · '),
    argsRaw: JSON.stringify({
      [zh ? '工具' : 'Tool']: label,
      [zh ? '步骤' : 'Step']: row.step,
      ...(task && { [zh ? '子任务' : 'Task']: task, [zh ? '执行轮次' : 'Run']: (row.cycle ?? 0) + 1 }),
      ...(parent && { [zh ? '父任务' : 'Parent']: parent }),
      ...(approval && { [zh ? '审批' : 'Approval']: approval }),
    }),
  }
}

// The Trajectory target pairs a result with the call ID in an assistant block.
// Publish one display-only tool group per turn at step zero, outside model steps.
// Neither the group nor the tool block enters the Chat or model event stream.
function group(zh: boolean): ConversationNodeDefinition<Map<string, ToolTrace>> {
  return {
    kind: 'bridge-tool-group',
    target: 'trajectory',
    match(event) {
      const row = read(event)
      return row ? { id: String(row.turn), role: 'start' } : null
    },
    start(_, { event }) {
      const row = read(event)!
      return new Map([[row.callId, row]])
    },
    update({ state }, { event }) {
      const row = read(event)!
      return new Map(state).set(row.callId, row)
    },
    buildViewNode({ key, kind, id, start, state }) {
      if (!start || !state) return null
      const { event, location } = start
      const node: AssistantMessageNode = {
        kind: 'assistant',
        turn: Number(id),
        step: 0,
        seq: event.seq,
        time: event.time,
        blocks: Array.from(state.values(), (row) => ({ kind: 'tool-call', ...head(row, zh) })),
      }
      return {
        key,
        kind,
        id,
        target: 'trajectory',
        location,
        anchorSeq: event.seq,
        data: { kind: 'node', node },
      }
    },
  }
}

function tool(zh: boolean): ConversationNodeDefinition<ToolTrace> {
  return {
    kind: 'bridge-tool',
    target: 'trajectory',
    match(event) {
      const row = read(event)
      return row ? { id: row.callId, role: 'start' } : null
    },
    start: (_, { event }) => read(event)!,
    update: (_, { event }) => read(event)!,
    buildViewNode({ key, kind, id, start, state: row, matches }) {
      if (!start || !row) return null
      const { event, location } = start
      const { name, callId, argsRaw } = head(row, zh)
      const base = { name, callId, args: PartialArguments.fromText(argsRaw), subCalls: [] }
      const last = matches.at(-1)!.event
      const text = [
        approvalSummary(row, zh),
        row.hostResult ? (zh ? 'DSH 执行结果 ' : 'DSH result ') + states[row.hostResult][zh ? 0 : 1] : '',
        (zh ? '内核回报 ' : 'Kernel report ') + states[row.state][zh ? 0 : 1],
        (zh ? '执行耗时 ' : 'Execution time ') +
          (row.durationMs === undefined ? '—' : row.durationMs + ' ms'),
        row.exit === undefined ? '' : (zh ? '退出码 ' : 'Exit code ') + row.exit,
        zh
          ? '已隐藏参数与输出，可展开对话中的工具查看详情。'
          : 'Arguments and output are hidden. Expand the tool in Chat for details.',
      ]
        .filter(Boolean)
        .join('\n')
      const root: ToolCallBlock =
        row.state === 'in_progress' || row.state === 'pending'
          ? { ...base, phase: 'start', argsRaw, time: row.started, turn: row.turn, step: row.step ?? 0 }
          : {
              ...base,
              kind: 'tool-result',
              call: { name, argsRaw },
              seq: last.seq,
              time: last.time,
              callTime: row.started,
              content: [{ type: 'text', text }],
              isError: (row.hostResult ?? row.state) !== 'completed',
            }
      return {
        key,
        kind,
        id,
        target: 'trajectory',
        location,
        anchorSeq: event.seq,
        data: { kind: 'tool', root },
      }
    },
  }
}

export function installTrajectory(ctx: Context) {
  let remove: (() => void)[] = []
  const register = () => {
    remove.forEach((dispose) => dispose())
    const zh = /^zh(?:-|$)/i.test(ctx.locale.getLocale().active)
    remove = [ctx.uiConversation.events.register(group(zh)), ctx.uiConversation.events.register(tool(zh))]
  }
  register()
  ctx.on('locale/change', register)
}
