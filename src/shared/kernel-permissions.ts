import { z } from 'zod'

export const claudeModes = ['default', 'plan', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'] as const
export const approvalPolicies = ['untrusted', 'on-request', 'never'] as const
export const sandboxPolicies = ['readOnly', 'workspaceWrite', 'dangerFullAccess'] as const
export const access = z.strictObject({
  mode: z.enum(claudeModes).optional(),
  approval: z.enum(approvalPolicies).optional(),
  sandbox: z.enum(sandboxPolicies).optional(),
})
export type Access = z.infer<typeof access>
export function elevated(choice: Access) {
  return (
    choice.mode === 'bypassPermissions' ||
    choice.sandbox === 'dangerFullAccess' ||
    choice.approval === 'never'
  )
}
const scope = z.enum(['session', 'workspace', 'all'])
export const changeAccess = z.strictObject({
  scope,
  choice: access,
  revision: z.string(),
  confirm: z.boolean().optional(),
  stop: z.boolean().optional(),
})
export type ChangeAccess = z.infer<typeof changeAccess>
export const permissionRequest = z.strictObject({
  provider: z.string().regex(/^acp-[a-z0-9_.-]{1,80}$/i),
  sid: z.string().min(1).max(256),
  change: changeAccess.optional(),
})
export const accessView = z.strictObject({
  kernel: z.enum(['claude', 'codex']),
  workspace: z.string(),
  revision: z.string(),
  requested: access,
  source: scope.optional(),
  session: access,
  workspaceDefault: access,
  globalDefault: access,
  actual: access.optional(),
  state: z.enum(['preset', 'pending', 'verified', 'unverified', 'rejected', 'confirm']),
  running: z.boolean(),
  unsupported: z.boolean().optional(),
})
export type AccessView = z.infer<typeof accessView>
export type PermissionRequest = z.infer<typeof permissionRequest>
