import { recipientLabel } from '../shared/delegation-history.ts'
import { useText } from './i18n.tsx'
import { useEffect, useState } from 'react'
import type { ThreadsResult } from '../shared/threads.ts'
import type { ThreadActions } from './threads.tsx'
import { Action } from './action.tsx'
import { IconAction } from './glyph.tsx'

const statuses: Record<string, [string, string]> = {
  completed: ['完成', 'Completed'],
  aborted: ['已停止', 'Stopped'],
  cancelled: ['已取消', 'Cancelled'],
  error: ['失败', 'Failed'],
  failed: ['未通过', 'Failed'],
  refusal: ['拒绝', 'Refused'],
  'max-tokens': ['达到上限', 'Token limit'],
  'not-started': ['未启动', 'Not started'],
  running: ['正在执行', 'Running'],
  unknown: ['未确认', 'Unconfirmed'],
  blocked: ['受阻', 'Blocked'],
  paused: ['已暂停', 'Paused'],
  full: ['全文', 'Full text'],
  truncated: ['已截断，请查子会话', 'Truncated, see child session'],
  empty: ['无正文', 'No text'],
  withheld: ['未回传正文', 'Text withheld'],
  unsent: ['未确认回传', 'Delivery unconfirmed'],
  submitted: ['已交给主会话，汇总未确认', 'Submitted, summary unconfirmed'],
}
export function DelegationHistory({
  sid,
  actions,
  locked,
  close,
}: {
  sid: string
  actions: ThreadActions
  locked: boolean
  close: () => void
}) {
  const [view, setView] = useState<ThreadsResult>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { remote } = actions
  const tr = useText()
  const { zh } = tr
  const label = (state: string) => statuses[state]?.[zh ? 0 : 1] ?? (zh ? '未确认' : 'Unknown')
  useEffect(() => {
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      const reply = await remote.threads({ action: 'delegations', sid }, ctrl.signal).catch(() => undefined)
      if (ctrl.signal.aborted) return
      if (reply?.ok && reply.value.ok) setView(reply.value)
      else setError('暂时无法读取委派回执。')
      if (
        locked ||
        (reply?.ok &&
          reply.value.delegations?.some((batch) => batch.items.some((item) => item.execution === 'running')))
      )
        timer = setTimeout(read, 1500)
    }
    void read()
    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [sid, remote, locked])
  async function retry(batch: string) {
    if (busy || locked) return
    setBusy(true)
    try {
      const r = await remote.threads({ action: 'summarize', sid, batch })
      if (!r.ok || !r.value.token || !(await actions.summarize(r.value.token))) throw Error()
      close()
    } catch {
      setError('未确认汇总，先核对主会话。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {error && <p role="alert">{tr.message(error)}</p>}
      {view?.orphans?.map((name, i) => (
        <p role="status" key={i}>
          {zh ? '无法确认共享任务的负责人，请在任务板核对' : 'Task owner unconfirmed, check the board'} ·{' '}
          {name}
        </p>
      ))}
      {!!view?.delegations?.length && (
        <small>
          {zh
            ? '停止主回合会请求停止当前委派，后代和独立后台工作可能继续。'
            : 'Stopping this turn requests a stop for its current delegation. Descendants and independent work may continue.'}
        </small>
      )}
      {view?.delegations?.map((batch) => (
        <article key={batch.id}>
          <b>
            {zh ? '手动委派' : 'Manual delegation'} · {new Date(batch.time).toLocaleString(tr.locale)}
          </b>
          <p>
            {batch.summary === 'completed'
              ? zh
                ? '主模型汇总已完成'
                : 'Parent summary completed'
              : batch.summary === 'empty'
                ? zh
                  ? '主模型未返回汇总正文'
                  : 'No summary text received'
                : label(batch.summary)}
          </p>
          {batch.items.map((item, i) => (
            <div key={i}>
              <b>
                {i + 1} · {recipientLabel(item.name, item, zh)}
              </b>{' '}
              {item.child && (
                <IconAction
                  name="jump"
                  label={zh ? '查看委派子会话' : 'Open delegated session'}
                  onClick={() => {
                    close()
                    actions.openChild(sid, item.child!, true)
                  }}
                />
              )}
              <p>
                {item.stopRequested && (zh ? '已请求停止 · ' : 'Stop requested · ')}
                {zh ? '执行' : 'Run'} {label(item.execution)} · {zh ? '结果核验' : 'Verification'}{' '}
                {label(item.status)} · {label(item.body)}
              </p>
            </div>
          ))}
          {batch.summary !== 'completed' &&
            batch.items.some((item) => item.child) &&
            !batch.items.some((item) => item.execution === 'running') && (
              <Action
                title={
                  zh
                    ? '只将已记录的结果提交给当前主模型，不重新执行子任务'
                    : 'Send recorded results to the current model without rerunning children'
                }
                disabled={locked || busy}
                onClick={() => void retry(batch.id)}
              >
                {zh ? '仅重试汇总' : 'Retry summary only'}
              </Action>
            )}
        </article>
      ))}
    </>
  )
}
