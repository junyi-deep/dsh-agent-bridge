import { useText } from './i18n.tsx'
import type { ToolActivity } from '../shared/bridge-session.ts'
import { Action } from './action.tsx'
import { Glyph } from './glyph.tsx'
import { useState } from 'react'

const kinds: Record<string, string> = {
  read: '读取',
  edit: '编辑',
  delete: '删除',
  move: '移动',
  search: '搜索',
  execute: '执行',
  think: '思考工具',
  fetch: '获取',
  switch_mode: '切换模式',
  other: '工具',
}
const origins = { kernel: '外部内核', mcp: 'MCP 回报', dsh: 'DSH 工具' }
const statuses: Record<string, string> = {
  pending: '等待中',
  in_progress: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  rejected: '已拒绝',
  unknown: '结果未知',
}

export function ToolCards({ items }: { items: ToolActivity[] }) {
  const tr = useText()
  const [open, setOpen] = useState<number>()
  const [all, showAll] = useState(false)
  if (!items.length) return null
  return (
    <section className="sab-tools" aria-label={tr('工具活动')}>
      <h3>
        {tr('工具活动')}
        <small>{items.length}</small>
      </h3>
      {(all ? items : items.slice(0, 5)).map((row) => {
        const expanded = open === row.order
        const label = [tr.message(kinds[row.kind]), row.program || row.name].filter(Boolean).join(' · ')
        return (
          <article key={row.order} data-state={row.state}>
            <Action
              type="button"
              title={tr('{0}{1} 的时间与执行结果', expanded ? tr('收起') : tr('展开'), label)}
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? undefined : row.order)}
            >
              <Glyph
                name={
                  row.kind === 'execute'
                    ? 'terminal'
                    : row.kind === 'edit'
                      ? 'edit'
                      : row.kind === 'search'
                        ? 'search'
                        : 'preview'
                }
              />
              <b>{label}</b>
              {!!row.count && (
                <small>
                  {row.count} {tr('个文件')}
                </small>
              )}
              {row.added !== undefined && (
                <small>
                  +{row.added} −{row.removed}
                </small>
              )}
              <small>{tr.message(statuses[row.state])}</small>
              <Glyph name="down" />
            </Action>
            {expanded && (
              <div>
                {row.targets?.length ? <p>{row.targets.join(' · ')}</p> : null}
                <small>
                  {row.origin && tr.message(origins[row.origin]) + ' · '}
                  {new Date(row.started).toLocaleTimeString(tr.locale)}
                  {row.duration !== undefined
                    ? ' · ' +
                      (row.duration < 1000
                        ? row.duration + ' ms'
                        : tr('{0} 秒', (row.duration / 1000).toFixed(1)))
                    : ''}
                  {row.exit !== undefined ? tr(' · 退出码 {0}', row.exit) : ''}
                </small>
              </div>
            )}
          </article>
        )
      })}
      {items.length > 5 && (
        <Action
          type="button"
          className="link"
          title={all ? tr('仅显示最近五次调用') : tr('查看当前连接的更多工具调用')}
          onClick={() => showAll(!all)}
          aria-expanded={all}
        >
          {all ? tr('收起') : tr('显示其他 {0} 项', items.length - 5)}
        </Action>
      )}
    </section>
  )
}
