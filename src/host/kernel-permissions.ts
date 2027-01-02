import type { Context } from '@deepseek-ai/cordis'
import { setTimeout as delay } from 'node:timers/promises'
import { hostname } from 'node:os'
import { realpathSync } from 'node:fs'
import type { PermissionRequest } from '../shared/kernel-permissions.ts'
import type { NativeAccess, NativeEvidence } from '#bridge-acp'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  access,
  changeAccess,
  elevated,
  type ChangeAccess,
  type AccessView,
} from '../shared/kernel-permissions.ts'

export interface PermissionScope {
  sid: string
  provider: string
  kernel: 'claude' | 'codex'
  account: string
  workspace: string
  environment: string
  directories?: string
  cwd: string
}
export const savedAccess = z.strictObject({
  choice: access,
  version: z.string(),
  target: z.string(),
  identity: z.string().optional(),
})
type Stored = z.infer<typeof savedAccess>
type Table = { get(key: string): Stored | undefined; put(key: string, data: Stored): Promise<void> }
const hash = (...input: unknown[]) => createHash('sha256').update(JSON.stringify(input)).digest('hex')

export class KernelPermissions {
  private live = new Map<
    string,
    { keys: string[]; controller: WeakRef<AbortController>; read: WeakRef<() => NativeEvidence> }
  >()
  private confirmations = new Map<string, { version: string; identity?: string }>()
  private observations = new Map<
    string,
    { revision: string; state: AccessView['state']; actual?: AccessView['actual']; identity?: string }
  >()
  constructor(private table: Table) {}
  private writes = Promise.resolve()
  private write(commit: () => Promise<void>) {
    const pending = this.writes.then(commit)
    this.writes = pending.catch(() => {})
    return pending
  }
  private resolve(s: PermissionScope) {
    const owner = [s.kernel, s.account, s.provider]
    const keys = {
      session: hash(...owner, 'session', s.sid),
      workspace: hash(...owner, 'workspace', s.workspace),
      all: hash(...owner, 'all'),
    }
    const session = this.table.get(keys.session),
      workspace = this.table.get(keys.workspace),
      all = this.table.get(keys.all)
    const source: ChangeAccess['scope'] | undefined = Object.keys(session?.choice ?? {}).length
      ? 'session'
      : Object.keys(workspace?.choice ?? {}).length
        ? 'workspace'
        : Object.keys(all?.choice ?? {}).length
          ? 'all'
          : undefined
    const record = source && this.table.get(keys[source])
    const target = (key: ChangeAccess['scope']) =>
      hash(keys[key], s.environment, ...(key === 'all' ? [] : [s.workspace, s.cwd, s.directories]))
    const revision = hash(target('session'), session?.version, workspace?.version, all?.version)
    return { keys, target, source, record, session, workspace, all, revision }
  }
  read(s: PermissionScope): AccessView {
    const { source, record, session, workspace, all, revision, keys } = this.resolve(s)
    const observed = this.observations.get(keys.session)
    const live = this.live.get(keys.session)
    let actual = observed?.actual
    let state: AccessView['state'] =
      observed?.revision === revision ? observed.state : observed ? 'pending' : 'preset'
    if (live && observed && (state === 'verified' || state === 'unverified')) {
      let evidence: NativeEvidence | undefined
      try {
        evidence = live.read.deref()?.()
      } catch {
        /* The last receipt is historical only. */
      }
      if (!evidence) state = 'unverified'
      else {
        actual = access.safeParse(evidence.actual).data
        if (record && elevated(record.choice) && evidence.identity !== observed.identity) state = 'confirm'
        else if (
          record &&
          Object.entries(record.choice).some(
            ([key, value]) => evidence.actual[key as keyof NativeAccess] !== value,
          )
        )
          state = 'pending'
        else
          state = (s.kernel === 'claude' ? actual?.mode : actual?.approval && actual.sandbox)
            ? 'verified'
            : 'unverified'
      }
    }
    return {
      kernel: s.kernel,
      workspace: s.cwd,
      source,
      revision,
      requested: record?.choice ?? {},
      session: session?.choice ?? {},
      workspaceDefault: workspace?.choice ?? {},
      globalDefault: all?.choice ?? {},
      state,
      actual,
      running: false,
    }
  }
  async set(s: PermissionScope, input: ChangeAccess) {
    const { scope, choice, revision, confirm } = changeAccess.parse(input)
    return this.write(async () => {
      const current = this.resolve(s)
      if (
        revision !== current.revision ||
        (s.kernel === 'claude' ? choice.approval || choice.sandbox : choice.mode)
      )
        throw Error('Permission target changed')
      if (elevated(choice) && !confirm) throw Error('Explicit confirmation required')
      const version = randomUUID()
      const key = current.keys[scope]
      const prior = this.observations.get(current.keys.session)
      const identity = prior ? prior.identity : current.record?.identity
      await this.table.put(key, { choice, version, target: current.target(scope) })
      if (elevated(choice)) this.confirmations.set(current.keys.session, { version, identity })
      for (const [session, entry] of this.live) {
        const controller = entry.controller.deref()
        if (!controller) this.live.delete(session)
        else if (entry.keys.includes(key)) controller.abort('expired')
      }
    })
  }
  async prepare(
    s: PermissionScope,
    boundary: {
      approvals?: AbortController
      read(): NativeEvidence
      apply(choice: NativeAccess): Promise<NativeEvidence>
    },
  ) {
    await this.writes
    const { source, record, revision, keys, target } = this.resolve(s)
    const choice = record?.choice ?? {}
    const evidence = boundary.read()
    const identity = evidence.identity
    const remember = (state: AccessView['state']) => {
      if (this.observations.size >= 256) this.observations.delete(this.observations.keys().next().value!)
      const actual = access.safeParse(boundary.read().actual).data
      this.observations.set(keys.session, { revision, state, actual, identity })
    }
    if (source && record && elevated(choice)) {
      const consent = this.confirmations.get(keys.session)
      const confirmed =
        consent?.version === record.version && (!consent.identity || consent.identity === identity)
      this.confirmations.delete(keys.session)
      if (record.target !== target(source) || (!confirmed && (!identity || record.identity !== identity))) {
        remember('confirm')
        throw Error('Reconfirm the elevated permission for this account and workspace')
      }
    }
    const unchanged = () => revision === this.resolve(s).revision
    const verify = () => {
      const result = boundary.read()
      return (
        unchanged() &&
        identity === result.identity &&
        Object.entries(choice).every(([key, value]) => result.actual[key as keyof NativeAccess] === value)
      )
    }
    try {
      if (!unchanged()) throw Error('Permission target changed')
      remember('pending')
      const current = await boundary.apply(choice)
      if (!verify()) throw Error('Unconfirmed permission change')
      if (source && record && elevated(choice) && identity && record.identity !== identity) {
        await this.write(async () => {
          if (!verify()) throw Error('Permission target changed')
          await this.table.put(keys[source], { ...record, identity })
        })
      }
      const full =
        s.kernel === 'claude' ? current.actual.mode : current.actual.approval && current.actual.sandbox
      // An in-flight turn keeps its kernel state. Subsequent or still-open
      // requests cannot use stale authorization after a policy change.
      if (boundary.approvals) {
        const affected = [keys.session]
        if (source !== 'session') affected.push(keys.workspace)
        if (source !== 'session' && source !== 'workspace') affected.push(keys.all)
        this.live.set(keys.session, {
          keys: affected,
          controller: new WeakRef(boundary.approvals),
          read: new WeakRef(boundary.read),
        })
      }
      remember(full ? 'verified' : 'unverified')
      return verify
    } catch (error) {
      remember('rejected')
      throw error
    }
  }
}

export function permissionService(ctx: Context, table: Table) {
  const permissions = new KernelPermissions(table)
  function target(sid: string, provider: string) {
    const profile = ctx.bridgeProfiles.lookup(provider)
    if (
      !profile?.available ||
      profile.route !== 'native' ||
      (profile.kernel !== 'claude' && profile.kernel !== 'codex')
    )
      return
    const registry = ctx.workspaceRegistry
    const workspace = registry.list().find((w) => w.sessionIds.some((id) => id === sid))
    const id = workspace?.sessionIds.find((id) => id === sid)
    if (!workspace || !id || registry.archivedSessionIds.includes(id)) return
    const agent = ctx.agents.get(id)
    // At startup the registry can restore a session before its agent is ready.
    // Only this transient state (null) is eligible for a bounded read retry.
    if (!agent) return null
    if (agent.session.header.origin === 'subagent') return
    const directory =
      agent.session.header.cwd ?? registry.environments.mainDirectory(workspace.defaultEnvironmentId)
    let cwd = directory
    try {
      cwd = realpathSync(directory)
    } catch {}
    const scope: PermissionScope = {
      sid,
      provider,
      workspace: workspace.id,
      cwd,
      kernel: profile.kernel,
      account: profile.account,
      directories: hash(
        workspace.defaultEnvironmentId,
        registry.environments?.get?.(workspace.defaultEnvironmentId)?.resources,
      ),
      environment: hash(
        hostname(),
        process.platform,
        process.getuid?.(),
        profile.accountProvider,
        ctx.bridgeProfiles.manager.executable(profile.kernel),
      ),
    }
    return { agent, scope }
  }
  return {
    async request({ sid, provider, change }: PermissionRequest) {
      let entry = target(sid, provider)
      for (const ms of [100, 250, 500, 1000, 2000]) {
        if (change || entry !== null) break
        await delay(ms)
        entry = target(sid, provider)
      }
      if (!entry) return null
      const { agent, scope } = entry
      if (change) {
        if (
          change.scope === 'session' &&
          (agent.model.current()?.provider ?? ctx.agentDefaultModel.currentSelection().provider) !== provider
        )
          return null
        await permissions.set(scope, change)
        if (
          change.stop &&
          change.scope === 'session' &&
          agent.status !== 'idle' &&
          agent.model.current()?.provider === provider
        )
          agent.cancel({ kind: 'user' }, { keepInbox: true })
      }
      const unsupported =
        ctx.get('agentBridgeResources', false)?.read(sid, provider).permissionIssue === 'unsupported'
      return { ...permissions.read(scope), running: agent.status !== 'idle', unsupported }
    },
    bypass(sid: string, provider: string, cwd: string) {
      const scope = target(sid, provider)?.scope
      return !!scope && scope.cwd === cwd && permissions.read(scope).requested.mode === 'bypassPermissions'
    },
    async prepare(
      sid: string,
      provider: string,
      cwd: string,
      boundary: Parameters<KernelPermissions['prepare']>[1],
    ) {
      const scope = target(sid, provider)?.scope
      if (!scope || scope.cwd !== cwd) throw Error('Kernel environment changed')
      const verify = await permissions.prepare(scope, boundary)
      return () => hash(scope) === hash(target(sid, provider)?.scope) && verify()
    },
  }
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgePermissions: ReturnType<typeof permissionService>
  }
}
