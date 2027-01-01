import { useText } from './i18n.tsx'
import { useEffect, useState } from 'react'
import type { ClaudeUsage, BridgeRemote } from '../shared/bridge-remote.ts'

const fields = [
  ['input', '未缓存输入'],
  ['read', '缓存读取'],
  ['write', '缓存写入'],
  ['output', '输出'],
] as const

export function ClaudeUsagePanel({
  remote,
  sid,
  running,
}: {
  remote: BridgeRemote
  sid: string
  running: boolean
}) {
  const tr = useText()
  const [usage, set] = useState<ClaudeUsage | null>()
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function load() {
      try {
        const result = await remote.claudeUsage({ sid }, abort.signal)
        if (!abort.signal.aborted) set(result.ok ? result.value : null)
      } catch {
        if (!abort.signal.aborted) set(null)
      }
      if (running && !abort.signal.aborted) timer = setTimeout(load, 15000)
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [sid, remote, running])
  return (
    <div className="sab-claude-usage">
      {usage ? (
        <>
          <small>{tr('本机 Claude Code 记录 · 其他插件可能采用不同的统计范围')}</small>
          <dl>
            {fields.map(([key, label]) => (
              <div key={key}>
                <dt>{tr(label)}</dt>
                <dd>{usage[key].toLocaleString(tr.locale)} tok</dd>
              </div>
            ))}
          </dl>
        </>
      ) : usage === null ? (
        tr('当前 Claude Code 会话暂无可核实的用量记录')
      ) : (
        tr('读取本机会话用量…')
      )}
    </div>
  )
}
