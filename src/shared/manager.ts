import { z } from 'zod'

export const kernelId = z.enum(['claude', 'codex', 'opencode', 'pi', 'agy'])
export type KernelId = z.infer<typeof kernelId>
const accountKernel = z.enum(['claude', 'codex'])
const provider = z.enum(['isolated', 'kimi', 'kimi-global', 'cc-switch'])
const route = z.enum(['acp', 'native'])
export const profileID = z.string().regex(/^p-[0-9a-f-]{36}$/)
const action = z.enum(['install', 'update', 'rollback', 'uninstall', 'login', 'diagnose', 'status'])
const id = z.union([z.literal('default'), z.uuid()])
const revision = z.union([z.literal('initial'), z.string().regex(/^[0-9a-f]{64}$/)])
// Callers may build an action separately, then attach this pair from the
// displayed row. The host checks both before it accepts any operation.
export const expectedManagerState = {
  expectedActive: id.optional(),
  expectedRevision: revision.optional(),
}
const safeName = (s: string) => !/(?:^|\s)(?:sk-|gh[pousr]_|AKIA|eyJ[\w-]+\.)/i.test(s)
const profile = {
  label: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[\p{L}\p{N} ._-]+$/u)
    .refine(safeName),
  keyEnv: z
    .string()
    .max(64)
    .regex(/^KIMI_(?:[A-Z0-9_]+_)?API_KEY$/)
    .optional(),
  model: z
    .string()
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_.-]*$/i)
    .refine(safeName)
    .optional(),
}
export const managerRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), accounts: z.enum(['ensure', 'refresh']).optional() }),
  z.strictObject({
    action: z.union([action, z.literal('cancel')]),
    accountId: id.optional(),
    selectAfter: z.boolean().optional(),
    kernel: kernelId,
    ...expectedManagerState,
  }),
  z.strictObject({
    action: z.enum(['disable', 'remove']),
    kernel: kernelId,
    profileId: profileID,
    ...expectedManagerState,
  }),
  z.strictObject({ action: z.literal('route'), kernel: accountKernel, route, ...expectedManagerState }),
  z.strictObject({
    action: z.literal('add'),
    purpose: z.enum(['login', 'loginAndSelect']).optional(),
    kernel: accountKernel,
    provider,
    ...profile,
    ...expectedManagerState,
  }),
  z.strictObject({
    action: z.literal('rename'),
    kernel: accountKernel,
    id: z.uuid(),
    label: profile.label,
    ...expectedManagerState,
  }),
  z.strictObject({
    action: z.literal('deleteAccount'),
    kernel: accountKernel,
    id: z.uuid(),
    ...expectedManagerState,
  }),
  z.strictObject({
    action: z.literal('editSource'),
    kernel: accountKernel,
    id: z.uuid(),
    model: profile.model.unwrap(),
    keyEnv: profile.keyEnv.unwrap(),
    ...expectedManagerState,
  }),
  z.strictObject({
    action: z.literal('changedIdentity'),
    kernel: accountKernel,
    id,
    ...expectedManagerState,
  }),
  z.strictObject({ action: z.literal('select'), kernel: accountKernel, id, ...expectedManagerState }),
])
export type ManagerRequest = z.infer<typeof managerRequest>
export const account = z.strictObject({ id, provider: z.union([z.literal('default'), provider]), ...profile })
export type Account = z.infer<typeof account>
const auth = z.enum(['unknown', 'signed-in', 'signed-out', 'configured'])
export const quotaReport = z.strictObject({
  at: z.int().positive(),
  windows: z
    .array(
      z.strictObject({
        remaining: z.number().min(0).max(100),
        minutes: z.int().positive(),
        reset: z.int().positive().optional(),
      }),
    )
    .max(8),
})
const row = z.strictObject({
  checked: z.strictObject({ id, auth }).optional(),
  quota: quotaReport.optional(),
  profileId: profileID.optional(),
  profiles: z.array(z.strictObject({ id: profileID, account: id, route, disabled: z.boolean() })).optional(),
  kernel: kernelId,
  installation: z.enum(['managed', 'external', 'missing']),
  version: z.string().max(48).optional(),
  route,
  auth,
  network: z.enum(['unknown', 'ok', 'failed']),
  detail: z.string().max(300).optional(),
  busy: action.optional(),
  disabled: z.boolean().optional(),
  rollback: z.string().optional(),
  repair: z.boolean().optional(),
  ownershipUnknown: z.boolean().optional(),
  externalPending: z.boolean().optional(),
  identityKnown: z.boolean().optional(),
  discovering: z.boolean().optional(),
  catalog: z.boolean().optional(),
  permissions: z.enum(['unknown', 'readable']).optional(),
  elapsedMs: z.number().nonnegative().optional(),
  checkingAccount: z.boolean().optional(),
  accounts: z.array(account).max(32),
  active: id,
  revision,
})
export type ManagerRow = z.infer<typeof row>
export const managerView = z.strictObject({
  activity: z
    .strictObject({
      revision: z.string().regex(/^[a-f0-9]{64}$/),
      running: z.int().nonnegative(),
      queued: z.int().nonnegative(),
      jobs: z.int().nonnegative(),
      members: z.int().nonnegative(),
    })
    .optional(),
  disabledCustom: z.array(z.strictObject({ id: z.string(), name: z.string() })).optional(),
  discovering: z.boolean().optional(),
  rows: z.array(row).max(5),
  error: z.string().max(300).optional(),
})
export type ManagerView = z.infer<typeof managerView>
