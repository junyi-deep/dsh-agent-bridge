import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AgentForm } from './custom-agents.tsx'
import type { Adapter, Health } from './kernels.ts'
import { Choice } from './choice.tsx'
import { Action } from './action.tsx'

type Catalog = {
  profileId: string
  name: string
  identity: string
  models: readonly { id: string; name: string }[]
}
type Source = Health & {
  reviewIdentity?: string
  reviewModels?: Catalog['models']
  devinReviewModels?: Catalog['models']
  openCodeReviewModels?: Catalog['models']
}
type Settings = {
  aiApproval?: boolean
  highRiskAction?: 'ask' | 'deny'
  reviewSelection?: { profileId: string; model: string; identity: string; includeClaude?: boolean }
}

export function ReviewSettings({
  form,
  adapter,
  agents,
  zh,
}: {
  form: AgentForm
  adapter?: Adapter
  agents?: Health[]
  zh: boolean
}) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const title = t('AI 辅助审批', 'AI-assisted approvals')
  const { value, revision, writable } = useSyncExternalStore(
    (fn) => form.subscribe(fn),
    () => form.getSnapshot(),
  )
  const current = value as Settings | undefined
  const [native, catalogs] = useState<readonly Catalog[]>([])
  const [pick, select] = useState<string>()
  const [consent, confirm] = useState(false)
  const [claude, include] = useState<boolean>()
  const [deny, risk] = useState<boolean>()
  const [busy, saving] = useState(false)
  const [error, report] = useState(false)
  useEffect(() => {
    let active = true
    if (adapter)
      void adapter
        .health({ recheck: false })
        .then((result) => {
          if (active && result.ok)
            catalogs((result.value as { nativeReviewCatalogs?: Catalog[] }).nativeReviewCatalogs ?? [])
        })
        .catch(() => {})
    return () => {
      active = false
    }
  }, [adapter, agents])
  const choices = [
    ...native,
    ...(agents ?? []).flatMap((row: Source) => {
      const models = row.reviewModels ?? row.devinReviewModels ?? row.openCodeReviewModels
      return models && row.reviewIdentity
        ? [{ name: row.name, profileId: row.id, identity: row.reviewIdentity, models }]
        : []
    }),
  ].flatMap((source) =>
    source.models.map((m) => ({
      id: JSON.stringify([source.profileId, source.identity, m.id]),
      label: source.name + ' · ' + m.name,
      profileId: source.profileId,
      model: m.id,
      identity: source.identity,
    })),
  )
  const saved = current?.reviewSelection
  const key = pick ?? (saved && JSON.stringify([saved.profileId, saved.identity, saved.model]))
  const recipient = choices.find((c) => c.id === key)
  useEffect(() => confirm(false), [key, revision])
  const includeClaude = claude ?? saved?.includeClaude ?? false
  const reject = deny ?? current?.highRiskAction === 'deny'
  const disabled = busy || !writable || revision === undefined
  async function save(enabled: boolean) {
    if (disabled || (enabled && (!consent || !recipient))) return
    const ops: Parameters<AgentForm['mutate']>[0][number][] = [
      { op: 'set', path: ['aiApproval'], value: enabled },
    ]
    if (enabled && recipient) {
      const { profileId, identity, model } = recipient
      ops.push(
        { op: 'set', path: ['reviewSelection'], value: { profileId, identity, model, includeClaude } },
        { op: 'set', path: ['highRiskAction'], value: reject ? 'deny' : 'ask' },
      )
    }
    saving(true)
    try {
      report(!(await form.mutate(ops, revision!)))
    } catch {
      report(true)
    } finally {
      saving(false)
      confirm(false)
    }
  }
  return (
    <section aria-label={title} className="sab-review">
      <h3>{title}</h3>
      <p>
        {!current?.aiApproval
          ? t('已关闭', 'Off')
          : saved &&
              choices.some(
                (c) =>
                  c.profileId === saved.profileId && c.model === saved.model && c.identity === saved.identity,
              )
            ? t('已启用', 'On')
            : t(
                '无法核实原审查接收方，请重新选择并授权。',
                'The original reviewer is unverified. Select a recipient and confirm consent.',
              )}
      </p>
      <p>
        {t(
          '优先使用内核自带审查。仅为可核实的 OpenCode、Devin 常规请求作单次决定。明确拒绝和强制人工确认仍有效，DSH 工具沿用宿主策略。',
          'Built-in kernel reviews take priority. Only verified routine OpenCode and Devin requests qualify for one-time decisions. Denials, mandatory human checks and DSH tool policies still apply.',
        )}
      </p>
      <Choice
        label={t('审查模型', 'Review model')}
        placeholder={
          choices.length
            ? t('选择审查模型', 'Choose reviewer')
            : t('尚无核实可用的审查模型', 'No verified review models')
        }
        items={choices}
        value={key ?? ''}
        onChange={(id) => {
          select(id)
          confirm(false)
        }}
      />
      <label>
        <input
          type="checkbox"
          checked={includeClaude}
          onChange={(e) => {
            include(e.target.checked)
            confirm(false)
          }}
        />
        {t('包括兼容且已核实的 Claude Code 请求', 'Include verified, compatible Claude Code requests')}
      </label>
      <label>
        <input
          type="checkbox"
          checked={reject}
          onChange={(e) => {
            risk(e.target.checked)
            confirm(false)
          }}
        />
        {t(
          '高风险直接拒绝，默认询问用户。不确定时转人工，无人值守则阻止操作。',
          'Deny high risk instead of asking. Uncertain reviews need a person and block unattended execution.',
        )}
      </label>
      {recipient && (
        <label>
          <input type="checkbox" checked={consent} onChange={(e) => confirm(e.target.checked)} />
          {t(
            '允许向以下模型发送脱敏任务、路径和变更内容，审查会消耗该账号额度。',
            'Allow sharing redacted tasks, paths and changes with this model. Reviews consume its account quota.',
          )}{' '}
          {recipient.label}
        </label>
      )}
      <div className="sab-inline">
        <Action
          type="button"
          title={t('保存审查接收方、范围与高风险策略', 'Save recipient, scope and high-risk policy')}
          disabled={disabled || !recipient || !consent}
          disabledReason={
            !recipient
              ? t('请先选择可用的审查模型', 'Select an available reviewer first')
              : !consent
                ? t('请先确认授权', 'Confirm consent first')
                : !writable
                  ? t('当前设置只读', 'Read-only settings')
                  : undefined
          }
          onClick={() => void save(true)}
        >
          {current?.aiApproval ? t('更新审查授权', 'Update consent') : t('启用审查', 'Enable review')}
        </Action>
        {current?.aiApproval && (
          <Action
            type="button"
            title={t('停止额外模型审查', 'Stop additional model reviews')}
            disabled={disabled}
            onClick={() => void save(false)}
          >
            {t('关闭审查', 'Disable review')}
          </Action>
        )}
      </div>
      {error && (
        <p role="alert">
          {t('保存失败，请重新核对审查设置。', 'Could not save. Check review settings again.')}
        </p>
      )}
    </section>
  )
}
