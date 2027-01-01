import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import type { ManagerView } from '../shared/manager.ts'
import { Action } from './action.tsx'

// DSH owns the switch. This panel remains advisory even when waiting. It
// never disables a package, resumes a queue or retries a stop on reconnect.
export function Lifecycle({ remote, locale }: { remote: BridgeRemote; locale?: Context['locale'] }) {
  const language = useSyncExternalStore(
    (notify) => locale?.subscribe(notify) ?? (() => {}),
    () => locale?.getLocale().active,
  )
  const t = (cn: string, en: string) => (language?.startsWith('zh') ? cn : en)
  const [state, set] = useState<ManagerView['activity']>()
  const [revision, confirm] = useState('')
  const [failed, error] = useState(false)
  const [busy, saving] = useState(false)
  const [refresh, reload] = useState(0)
  useEffect(() => {
    if (busy || revision) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const response = await remote.manage({ action: 'activity' }, signal)
        if (!signal.aborted) set(response.ok ? response.value.activity : undefined)
      } catch {
        if (!signal.aborted) set(undefined)
      }
      if (!signal.aborted) timer = setTimeout(load, 2500)
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [busy, revision, remote, refresh])
  async function stop() {
    if (!revision || busy) return
    saving(true)
    try {
      const response = await remote.manage({ action: 'activity', stop: revision })
      error(!response.ok || !!response.value.error)
    } catch {
      error(true)
    } finally {
      saving(false)
      confirm('')
    }
  }
  return (
    <section>
      <h3>{t('停用或卸载前', 'Before disabling or uninstalling')}</h3>
      <p role="status">
        {!state
          ? t('正在核对任务，状态未确认。', 'Checking work. Status unconfirmed.')
          : t(
              `会话运行中 ${state.running} · 排队 ${state.queued} · 后台成员 ${state.members} · 管理操作 ${state.jobs}`,
              `Running chats ${state.running} · Queued ${state.queued} · Background members ${state.members} · Management jobs ${state.jobs}`,
            )}
      </p>
      <p>
        {t(
          '直接停用可能中断任务、审批和登录。可等待此处更新，完成后再用上方开关停用。外部客户端和独立后台任务可能继续。',
          'Disabling may interrupt tasks, approvals and sign-in. Wait here for status updates before using the switch above. External clients and independent tasks may continue.',
        )}
      </p>
      {state &&
        (state.running > 0 || state.jobs > 0) &&
        (revision ? (
          <>
            <p role="alert">
              {t(
                '请求停止所列运行中的会话与管理操作，保留队列。已经执行的操作无法撤回。',
                'Request cancellation of the listed chats and management jobs. Queues are kept. Completed actions cannot be undone.',
              )}
            </p>
            <Action
              disabled={busy}
              title={t('继续等待，不中断任务', 'Wait without interruption')}
              onClick={() => confirm('')}
            >
              {t('继续等待', 'Keep waiting')}
            </Action>
            <Action
              disabled={busy}
              title={t('向所列任务请求停止，不清空队列', 'Request cancellation and preserve queued messages')}
              onClick={() => void stop()}
            >
              {t('确认请求停止', 'Confirm stop request')}
            </Action>
          </>
        ) : (
          <Action
            title={t('查看停止这些任务的影响', 'Review the effects of stopping these tasks')}
            onClick={() => confirm(state.revision)}
          >
            {t('停止任务…', 'Stop tasks…')}
          </Action>
        ))}
      {failed && (
        <p role="alert">
          {t('未确认停止，请核实最新任务状态。', 'Stop unconfirmed. Check the latest status.')}
        </p>
      )}
      {!state && (
        <Action title={t('刷新当前任务状态', 'Refresh task status')} onClick={() => reload((n) => n + 1)}>
          {t('重新核对', 'Check again')}
        </Action>
      )}
      <p>
        {t(
          '空闲 15 分钟后仅释放可恢复的连接。无法确认恢复时会保留到宿主释放，可能继续占用内存。',
          'After 15 idle minutes, only resumable connections are released. Others may use memory until the host releases them.',
        )}
      </p>
      <p>
        {t(
          '同一环境默认保留设置、账号、绑定和停用选择。停用期间 DSH 仍可读取已保存的会话、草稿和轨迹。移除账号、配置或托管安装需在内核设置中分别确认，不会删除外部程序或原生历史。',
          'Settings, accounts, bindings and disabled choices are retained in this environment. DSH can still read saved chats, drafts and traces. Remove accounts, profiles or managed installations separately in kernel settings. External programs and native history are preserved.',
        )}
      </p>
    </section>
  )
}
