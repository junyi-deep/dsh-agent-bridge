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
  const [open, setOpen] = useState<number>()
  const [all, showAll] = useState(false)
  if (!items.length) return null
  return (
    <section className="sab-tools" aria-label="工具活动">
      <h3>
        工具活动 <small>{items.length}</small>
      </h3>
      {(all ? items : items.slice(0, 5)).map((row) => {
        const expanded = open === row.order
        const label = [kinds[row.kind], row.program || row.name].filter(Boolean).join(' · ')
        return (
          <article key={row.order} data-state={row.state}>
            <Action
              type="button"
              title={(expanded ? '收起' : '展开') + label + ' 的时间与执行结果'}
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
              {!!row.count && <small>{row.count} 个文件</small>}
              {row.added !== undefined && (
                <small>
                  +{row.added} −{row.removed}
                </small>
              )}
              <small>{statuses[row.state]}</small>
              <Glyph name="down" />
            </Action>
            {expanded && (
              <div>
                {row.targets?.length ? <p>{row.targets.join(' · ')}</p> : null}
                <small>
                  {row.origin && origins[row.origin] + ' · '}
                  {new Date(row.started).toLocaleTimeString('zh-CN')}
                  {row.duration !== undefined
                    ? ' · ' +
                      (row.duration < 1000 ? row.duration + ' ms' : (row.duration / 1000).toFixed(1) + ' 秒')
                    : ''}
                  {row.exit !== undefined ? ' · 退出码 ' + row.exit : ''}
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
          title={all ? '仅显示最近五次调用' : '查看当前连接的更多工具调用'}
          onClick={() => showAll(!all)}
          aria-expanded={all}
        >
          {all ? '收起' : '显示其他 ' + (items.length - 5) + ' 项'}
        </Action>
      )}
    </section>
  )
}
